'use strict';
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const { JsonStore } = require('./store');
const { KvStore, KvFiles, KvRateLimit, seedKv } = require('./kv');
const { Auth, RateLimit } = require('./auth');
const { cleanProduct, cleanStore, cleanOrder, slugify, str, badRequest, asciiDigits } = require('./validate');

// Pakistan time is UTC+5 all year (no daylight saving). Used for the orders spreadsheet.
const pkTime = (t) => new Date(new Date(t).getTime() + 5 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
const STATUS_NAMES = { new: 'New', confirmed: 'Confirmed', delivered: 'Delivered', cancelled: 'Cancelled' };
const { saveUpload, removeImages, sweepOrphans, DiskFiles } = require('./images');
const { renderShop, notFoundHTML, sitemapXML, robotsTXT } = require('./pages');
const H = require('./http');

const ORDER_STATUSES = ['new', 'confirmed', 'delivered', 'cancelled'];

async function seed(dataDir, seedDir) {
  await fsp.mkdir(path.join(dataDir, 'uploads'), { recursive: true });
  if (!seedDir || fs.existsSync(path.join(dataDir, 'products.json'))) return false;
  for (const f of ['store.json', 'products.json']) {
    if (!fs.existsSync(path.join(dataDir, f))) await fsp.copyFile(path.join(seedDir, f), path.join(dataDir, f));
  }
  const seedUploads = path.join(seedDir, 'uploads');
  if (fs.existsSync(seedUploads)) {
    for (const f of await fsp.readdir(seedUploads)) {
      const to = path.join(dataDir, 'uploads', f);
      if (!fs.existsSync(to)) await fsp.copyFile(path.join(seedUploads, f), to);
    }
  }
  return true;
}

async function createApp(opts) {
  const publicDir = opts.publicDir;
  // Page templates live outside public/ so a static host can never serve them unfilled.
  const viewsDir = opts.viewsDir || path.join(publicDir, '..', 'views');
  // opts.kv (Upstash Redis, used on Vercel) replaces the data folder: see kv.js.
  const kv = opts.kv || null;
  const dataDir = opts.dataDir;
  const uploadsDir = kv ? null : path.join(dataDir, 'uploads');
  const siteUrl = opts.siteUrl || '';
  const log = opts.log || console;

  const seeded = kv ? await seedKv(kv, opts.seedDir) : await seed(dataDir, opts.seedDir);
  const db = kv ? new KvStore(kv) : new JsonStore(dataDir);
  const files = kv ? new KvFiles(kv, opts.seedDir && path.join(opts.seedDir, 'uploads')) : new DiskFiles(uploadsDir);
  const auth = new Auth(db);
  const authState = await auth.init(opts.adminPassword);

  const limit = (kind, max) => (kv ? new KvRateLimit(kv, kind, max, 10 * 60_000) : new RateLimit(max, 10 * 60_000));
  const loginLimit = limit('login', opts.loginAttempts || 5);
  const orderLimit = limit('order', opts.ordersPerWindow || 8);
  const staticCache = new Map(); // gz cache: file -> { mtimeMs, gz }

  const getStore = () => db.read('store', { name: 'Shop', whatsapp: '', categories: [] });
  const getProducts = () => db.read('products', []);

  const sweep = async () => {
    const n = await sweepOrphans(files, await getProducts()).catch(() => 0);
    if (n) log.log(`Removed ${n} unused photo file(s).`);
  };
  sweep();
  const sweepTimer = setInterval(sweep, 12 * 3600_000);
  sweepTimer.unref();

  async function isAdmin(req) { return auth.validSession(H.cookies(req).lm_session); }

  function sessionCookie(req, token, maxAge) {
    return `lm_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${H.isHttps(req) ? '; Secure' : ''}`;
  }

  // ---------- API ----------
  async function api(req, res, url) {
    const route = url.pathname;
    const m = req.method;
    const ip = H.clientIp(req);
    const changing = m !== 'GET' && m !== 'HEAD';
    if (changing && !H.sameOrigin(req)) throw H.httpError(403, 'This request did not come from the shop. Reload the page and try again.');

    if (route === '/api/products' && m === 'GET') return H.json(req, res, 200, await getProducts());
    if (route === '/api/store' && m === 'GET') return H.json(req, res, 200, await getStore());

    if (route === '/api/orders' && m === 'POST') {
      const body = await H.readBody(req, 64_000);
      if (body.website) return H.json(req, res, 201, { id: '', total: 0 }); // hidden field: only bots fill it
      // Only saved orders count toward the limit, so a customer fixing a typo is never blocked.
      if (await orderLimit.blocked(ip)) throw Object.assign(H.httpError(429, 'Too many orders from this connection. Send your order on WhatsApp directly.'), { retryAfter: await orderLimit.retryAfter(ip) });
      const order = cleanOrder(body, await getProducts());
      const saved = await db.update('orders', [], (orders) => {
        const next = orders.reduce((mx, o) => Math.max(mx, Number(String(o.id).replace(/\D/g, '')) || 0), 1000) + 1;
        const o = { id: 'LM-' + next, createdAt: new Date().toISOString(), status: 'new', ...order };
        orders.push(o);
        return o;
      });
      await orderLimit.hit(ip);
      return H.json(req, res, 201, { id: saved.id, total: saved.total });
    }

    if (route === '/api/admin/login' && m === 'POST') {
      if (await loginLimit.blocked(ip)) throw H.httpError(429, 'Too many wrong passwords. Wait 10 minutes and try again.');
      if (!(await auth.enabled())) throw H.httpError(503, 'No admin password is set yet. Start the server with ADMIN_PASSWORD set (see README).');
      const body = await H.readBody(req, 4_000);
      if (!(await auth.checkPassword(String(body.password || '')))) {
        await loginLimit.hit(ip);
        throw H.httpError(401, 'Wrong password.');
      }
      await loginLimit.clear(ip);
      const s = await auth.createSession();
      return H.json(req, res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, s.token, s.maxAge) });
    }
    if (route === '/api/admin/logout' && m === 'POST') {
      await auth.endSession(H.cookies(req).lm_session);
      return H.json(req, res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
    }
    if (route === '/api/admin/me' && m === 'GET') {
      return H.json(req, res, 200, { admin: await isAdmin(req), enabled: await auth.enabled() });
    }

    if (!route.startsWith('/api/admin/')) throw H.httpError(404, 'Not found.');
    if (!(await isAdmin(req))) throw H.httpError(401, 'Your login has ended. Log in again.');

    if (route === '/api/admin/data' && m === 'GET') {
      return H.json(req, res, 200, { store: await getStore(), products: await getProducts() });
    }

    // Products
    if (route === '/api/admin/products' && m === 'POST') {
      const body = await H.readBody(req, 200_000);
      const store = await getStore();
      const p = await db.update('products', [], (products) => {
        const prod = cleanProduct(body, null, store.categories);
        let id = slugify(prod.name);
        let n = 2;
        while (products.some((x) => x.id === id)) id = slugify(prod.name) + '-' + n++;
        prod.id = id;
        prod.createdAt = new Date().toISOString();
        prod.order = products.length ? Math.min(...products.map((x) => x.order || 0)) - 1 : 0;
        products.push(prod);
        return prod;
      });
      return H.json(req, res, 201, p);
    }
    let mm = route.match(/^\/api\/admin\/products\/([a-z0-9-]+)$/);
    if (mm && (m === 'PUT' || m === 'DELETE')) {
      const id = mm[1];
      const body = m === 'PUT' ? await H.readBody(req, 200_000) : null;
      const store = m === 'PUT' ? await getStore() : null;
      let dropped = [];
      const result = await db.update('products', [], (products) => {
        const i = products.findIndex((x) => x.id === id);
        if (i < 0) throw H.httpError(404, 'This product was not found. It may have been deleted on another device.');
        const before = products[i].images || [];
        if (m === 'DELETE') { products.splice(i, 1); dropped = before; return { ok: true }; }
        products[i] = cleanProduct(body, products[i], store.categories);
        dropped = before.filter((x) => !products[i].images.includes(x));
        return products[i];
      });
      const used = new Set((await getProducts()).flatMap((x) => x.images || []));
      await removeImages(files, dropped, used);
      return H.json(req, res, 200, result);
    }
    mm = route.match(/^\/api\/admin\/products\/([a-z0-9-]+)\/move$/);
    if (mm && m === 'POST') {
      const body = await H.readBody(req, 1_000);
      const dir = body.direction === 'up' ? -1 : 1;
      const list = await db.update('products', [], (products) => {
        products.sort((a, b) => (a.order || 0) - (b.order || 0));
        products.forEach((p, i) => { p.order = i; });
        const i = products.findIndex((x) => x.id === mm[1]);
        if (i < 0) throw H.httpError(404, 'This product was not found.');
        const j = i + dir;
        if (j >= 0 && j < products.length) [products[i].order, products[j].order] = [products[j].order, products[i].order];
        return products.map((p) => ({ id: p.id, order: p.order }));
      });
      return H.json(req, res, 200, list);
    }

    if (route === '/api/admin/upload' && m === 'POST') {
      const body = await H.readBody(req, 4_400_000); // Vercel refuses request bodies over 4.5 MB
      const p = await saveUpload(files, body);
      return H.json(req, res, 201, { path: p });
    }

    if (route === '/api/admin/store' && m === 'PUT') {
      const body = await H.readBody(req, 30_000);
      const products = await getProducts();
      const store = await db.update('store', {}, (cur) => {
        const next = cleanStore(body, cur);
        const ids = new Set(next.categories.map((c) => c.id));
        const orphan = products.find((p) => !ids.has(p.category));
        if (orphan) throw badRequest(`“${orphan.name}” is still in a category you removed. Move it first.`);
        Object.keys(cur).forEach((k) => delete cur[k]);
        Object.assign(cur, next);
        return next;
      });
      return H.json(req, res, 200, store);
    }

    if (route === '/api/admin/password' && m === 'POST') {
      const body = await H.readBody(req, 4_000);
      if (!(await auth.checkPassword(String(body.current || '')))) throw H.httpError(400, 'Your current password is not correct.');
      await auth.setPassword(String(body.next || ''));
      const s = await auth.createSession();
      return H.json(req, res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, s.token, s.maxAge) });
    }

    // Orders
    if (route === '/api/admin/orders' && m === 'GET') {
      return H.json(req, res, 200, (await db.read('orders', [])).slice().reverse());
    }
    if (route === '/api/admin/orders.csv' && m === 'GET') {
      const orders = (await db.read('orders', [])).slice().reverse();
      const cell = (v) => {
        let s = String(v == null ? '' : v);
        if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formulas
        return '"' + s.replace(/"/g, '""') + '"';
      };
      const rows = [['Order', 'Date (Pakistan time)', 'Status', 'Name', 'Phone', 'Address', 'Note', 'Items', 'Total (Rs)']].concat(orders.map((o) => [
        o.id, pkTime(o.createdAt), STATUS_NAMES[o.status] || o.status, o.customer.name, asciiDigits(o.customer.phone), o.customer.address, o.customer.note,
        o.items.map((it) => `${it.name}${it.size ? ' (' + it.size + ')' : ''} x ${it.qty}`).join('; '), o.total,
      ]));
      const csv = '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
      return H.send(req, res, 200, csv, H.MIME['.csv'], { 'Content-Disposition': `attachment; filename="loralai-mart-orders-${pkTime(Date.now()).slice(0, 10)}.csv"` });
    }
    mm = route.match(/^\/api\/admin\/orders\/(LM-\d+)$/);
    if (mm && (m === 'PATCH' || m === 'DELETE')) {
      const body = m === 'PATCH' ? await H.readBody(req, 2_000) : null;
      if (m === 'PATCH' && !ORDER_STATUSES.includes(body.status)) throw badRequest('Unknown order status.');
      const out = await db.update('orders', [], (orders) => {
        const i = orders.findIndex((x) => x.id === mm[1]);
        if (i < 0) throw H.httpError(404, 'This order was not found.');
        if (m === 'DELETE') { orders.splice(i, 1); return { ok: true }; }
        orders[i].status = body.status;
        orders[i].updatedAt = new Date().toISOString();
        return orders[i];
      });
      return H.json(req, res, 200, out);
    }

    throw H.httpError(404, 'Not found.');
  }

  // ---------- static files ----------
  async function serveFile(req, res, file, cacheControl) {
    let st;
    try { st = await fsp.stat(file); } catch { return false; }
    if (!st.isFile()) return false;
    const ext = path.extname(file).toLowerCase();
    const type = H.MIME[ext] || 'application/octet-stream';
    const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const headers = { 'Content-Type': type, 'Cache-Control': cacheControl, ETag: etag, Vary: 'Accept-Encoding' };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return true; }
    const gzipOk = /\bgzip\b/.test(req.headers['accept-encoding'] || '') && /^(text\/|application\/(json|javascript|xml)|image\/svg)/.test(type);
    if (gzipOk) {
      let c = staticCache.get(file);
      if (!c || c.mtimeMs !== st.mtimeMs) {
        c = { mtimeMs: st.mtimeMs, gz: zlib.gzipSync(await fsp.readFile(file), { level: 9 }) };
        staticCache.set(file, c);
      }
      res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': c.gz.length });
      res.end(req.method === 'HEAD' ? undefined : c.gz);
      return true;
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req.method === 'HEAD') { res.end(); return true; }
    fs.createReadStream(file).pipe(res);
    return true;
  }

  function within(dir, rel) {
    const file = path.normalize(path.join(dir, rel));
    return file.startsWith(dir + path.sep) ? file : null;
  }

  async function page(req, res, url) {
    const p = url.pathname;
    const base = H.origin(req, siteUrl);
    if (p === '/' || p === '/index.html') {
      if (p === '/index.html') { res.writeHead(301, { Location: '/' }); return res.end(); }
      const html = renderShop({ viewsDir, store: await getStore(), products: await getProducts(), base, cat: url.searchParams.get('c'), q: url.searchParams.get('q') });
      return H.send(req, res, 200, html, H.MIME['.html'], { 'Cache-Control': 'no-cache' });
    }
    const pm = p.match(/^\/p\/([a-z0-9-]+)\/?$/);
    if (pm) {
      const products = await getProducts();
      if (products.some((x) => x.id === pm[1])) {
        const html = renderShop({ viewsDir, store: await getStore(), products, base, productId: pm[1] });
        return H.send(req, res, 200, html, H.MIME['.html'], { 'Cache-Control': 'no-cache' });
      }
      return H.send(req, res, 404, notFoundHTML(await getStore()), H.MIME['.html']);
    }
    if (p === '/admin' || p === '/admin/') return serveFile(req, res, path.join(viewsDir, 'admin.html'), 'no-cache');
    if (p === '/admin.html') { res.writeHead(301, { Location: '/admin' }); return res.end(); }
    if (p === '/sitemap.xml') return H.send(req, res, 200, sitemapXML(await getStore(), await getProducts(), base), H.MIME['.xml'], { 'Cache-Control': 'public, max-age=3600' });
    if (p === '/robots.txt') return H.send(req, res, 200, robotsTXT(base), H.MIME['.txt'], { 'Cache-Control': 'public, max-age=86400' });
    if (p === '/healthz') return H.json(req, res, 200, { ok: true });
    if (p === '/favicon.ico') return serveFile(req, res, path.join(publicDir, 'assets', 'mark.svg'), 'public, max-age=604800');

    let rel;
    try { rel = decodeURIComponent(p); } catch { throw H.httpError(400, 'Bad address.'); }
    if (rel.includes('\0')) throw H.httpError(400, 'Bad address.');

    if (rel.startsWith('/uploads/')) {
      const name = rel.slice('/uploads/'.length);
      if (!/^[a-z0-9-]+\.(webp|jpg|jpeg|png)$/.test(name)) return notFound(req, res);
      // Photo names are unique and never change, so browsers and Vercel's CDN may keep them a month.
      const long = 'public, max-age=2592000, s-maxage=2592000, immutable';
      const orig = name.replace(/-(sm|og)\.(webp|jpg|jpeg|png)$/, '');
      const fallbacks = orig === name ? [] : ['webp', 'jpg', 'jpeg', 'png'].map((ext) => `${orig}.${ext}`);
      if (files.kind === 'kv') {
        for (const n of [name, ...fallbacks]) {
          const f = await files.read(n);
          if (f) return sendPhoto(req, res, n, f.buf, n === name ? long : 'public, max-age=86400, s-maxage=86400');
        }
        return notFound(req, res);
      }
      const file = within(uploadsDir, name);
      if (file && await serveFile(req, res, file, long)) return;
      // A missing small or share copy falls back to the full photo.
      for (const n of fallbacks) {
        const f = within(uploadsDir, n);
        if (f && await serveFile(req, res, f, 'public, max-age=86400')) return;
      }
      return notFound(req, res);
    }
    if (rel.startsWith('/assets/') || rel === '/site.webmanifest') {
      const file = within(publicDir, rel);
      if (file && await serveFile(req, res, file, 'no-cache')) return;
    }
    return notFound(req, res);
  }

  function sendPhoto(req, res, name, buf, cacheControl) {
    const etag = `"${buf.length.toString(36)}-${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 10)}"`;
    const headers = { 'Content-Type': H.MIME[path.extname(name).toLowerCase()] || 'application/octet-stream', 'Cache-Control': cacheControl, ETag: etag };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(200, { ...headers, 'Content-Length': buf.length });
    return res.end(req.method === 'HEAD' ? undefined : buf);
  }

  async function notFound(req, res) {
    return H.send(req, res, 404, notFoundHTML(await getStore()), H.MIME['.html']);
  }

  const handler = async (req, res) => {
    H.securityHeaders(req, res);
    let url;
    try { url = new URL(req.url, 'http://local'); } catch { return H.send(req, res, 400, 'Bad request'); }
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return H.json(req, res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, HEAD' });
      return await page(req, res, url);
    } catch (e) {
      if (res.headersSent) { res.destroy(); return; }
      const status = e.status || 500;
      if (status >= 500) log.error(new Date().toISOString(), req.method, url.pathname, e);
      const headers = e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {};
      const msg = e.status ? e.message : 'Something went wrong on the server. Try again in a moment.';
      if (url.pathname.startsWith('/api/')) return H.json(req, res, status, { error: msg }, headers);
      return H.send(req, res, status, msg, 'text/plain; charset=utf-8', headers);
    }
  };
  const server = http.createServer(handler);
  server.headersTimeout = 20_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 5_000;

  async function close() {
    clearInterval(sweepTimer);
    await new Promise((r) => server.close(() => r()));
    await db.flush();
  }

  return { server, handler, db, auth, authState, seeded, close };
}

module.exports = { createApp };
