'use strict';
// Run: npm test   (uses Node's built-in test runner; no packages needed)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../lib/app');

const ROOT = path.join(__dirname, '..', '..');
const PASSWORD = 'test-password-123';
let app; let base; let dataDir; let host;
const quiet = { log() {}, error() {} };

async function start(dir) {
  const a = await createApp({
    publicDir: path.join(ROOT, 'frontend', 'public'), viewsDir: path.join(ROOT, 'frontend', 'views'), seedDir: path.join(ROOT, 'backend', 'seed'), dataDir: dir,
    adminPassword: PASSWORD, log: quiet, ordersPerWindow: 4, loginAttempts: 3,
  });
  await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
  return a;
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-test-'));
  app = await start(dataDir);
  host = `127.0.0.1:${app.server.address().port}`;
  base = `http://${host}`;
});
after(async () => {
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// Requests as the shop's own pages make them (same-origin JSON).
function req(p, { method = 'GET', body, cookie, origin = base, headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (cookie) h.cookie = cookie;
  if (origin && method !== 'GET') h.origin = origin;
  return fetch(base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
}
async function login() {
  const r = await req('/api/admin/login', { method: 'POST', body: { password: PASSWORD } });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
}
const tinyWebp = () => 'data:image/webp;base64,' + Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ' + 'x'.repeat(40), 'latin1').toString('base64');
const tinyJpeg = () => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]).toString('base64');

test('first start copies the starting catalog and photos into the data folder', () => {
  assert.ok(app.seeded);
  assert.ok(fs.existsSync(path.join(dataDir, 'products.json')));
  assert.ok(fs.readdirSync(path.join(dataDir, 'uploads')).length > 20);
  assert.equal(app.authState, 'created');
  const auth = JSON.parse(fs.readFileSync(path.join(dataDir, 'auth.json'), 'utf8'));
  assert.match(auth.passwordHash, /^scrypt\$/);
  assert.ok(!JSON.stringify(auth).includes(PASSWORD), 'password is never stored in plain text');
});

test('home page is server-rendered with products, store details and data', async () => {
  const r = await req('/');
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /Exosome Anti Hair Fall/);
  assert.match(html, /class="tag-off">35% off/);
  assert.match(html, /<script id="lm-data" type="application\/json">/);
  assert.match(html, /og:image" content="http:\/\/127\.0\.0\.1:\d+\/assets\/og\.jpg"/);
  assert.doesNotMatch(html, /\{\{\w+\}\}/, 'no template tokens left');
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
});

test('category filter and product pages render with their own titles', async () => {
  const cat = await (await req('/?c=baby')).text();
  assert.match(cat, /<title>Baby care \| Loralai Mart<\/title>/);
  assert.match(cat, /Colisan Syrup/);
  assert.doesNotMatch(cat, /Glutared Whitening Boost<\/a>/);
  const prod = await (await req('/p/selco-glutared')).text();
  assert.match(prod, /<title>Glutared Whitening Boost, 30 capsules \| Loralai Mart<\/title>/);
  assert.match(prod, /og:image" content="[^"]+\/uploads\/selco-glutared-1-og\.jpg"/);
  assert.match(prod, /"@type":"Product"/);
  assert.match(prod, /"priceCurrency":"PKR"/);
});

test('unknown pages and products get a 404 page', async () => {
  for (const p of ['/p/not-a-product', '/nothing-here', '/assets/nope.css']) {
    const r = await req(p);
    assert.equal(r.status, 404, p);
    assert.match(await r.text(), /not on our shelf/);
  }
});

test('private files and path tricks are refused', async () => {
  for (const p of ['/data/orders.json', '/../server.js', '/%2e%2e/server.js', '/assets/..%2f..%2fserver.js', '/uploads/..%2fauth.json', '/index.html', '/lib/app.js', '/seed/products.json']) {
    const r = await req(p);
    assert.ok([301, 400, 404].includes(r.status), `${p} -> ${r.status}`);
    if (r.status !== 301) assert.doesNotMatch(await r.text(), /passwordHash|require\(/);
  }
});

test('photos: small and share copies are served, and fall back to the full photo', async () => {
  const sm = await req('/uploads/selco-glutared-1-sm.webp');
  assert.equal(sm.status, 200);
  assert.equal(sm.headers.get('content-type'), 'image/webp');
  assert.match(sm.headers.get('cache-control'), /max-age=2592000/);
  fs.unlinkSync(path.join(dataDir, 'uploads', 'selco-radiant-2-sm.webp'));
  const fb = await req('/uploads/selco-radiant-2-sm.webp');
  assert.equal(fb.status, 200, 'falls back to the full photo');
});

test('text files are gzipped and support 304 revalidation', async () => {
  const r = await req('/assets/style.css', { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-encoding'), 'gzip');
  const etag = r.headers.get('etag');
  const again = await req('/assets/style.css', { headers: { 'if-none-match': etag } });
  assert.equal(again.status, 304);
});

test('sitemap, robots and health check', async () => {
  const sm = await (await req('/sitemap.xml')).text();
  assert.match(sm, /\/p\/selco-glutared<\/loc>/);
  const robots = await (await req('/robots.txt')).text();
  assert.match(robots, /Disallow: \/admin/);
  assert.deepEqual(await (await req('/healthz')).json(), { ok: true });
});

test('orders: validated, priced by the server, numbered and rate limited', async () => {
  let r = await req('/api/orders', { method: 'POST', body: { items: [], customer: {} } });
  assert.equal(r.status, 400);
  r = await req('/api/orders', { method: 'POST', body: { items: [{ id: 'dk-1000-chewable', qty: 2 }], customer: { name: 'A', phone: '12', address: 'Somewhere long' } } });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /phone/);
  // Price sent by the browser is ignored; unpriced products are dropped.
  r = await req('/api/orders', { method: 'POST', body: {
    items: [{ id: 'dk-1000-chewable', qty: 2, price: 1 }, { id: 'everwell-onion-shampoo', qty: 1 }, { id: 'dk-1000-chewable', qty: 1 }],
    customer: { name: 'Test Buyer', phone: '0300 1234567', address: 'House 1, Loralai' } } });
  assert.equal(r.status, 201);
  const first = await r.json();
  assert.equal(first.id, 'LM-1001');
  assert.equal(first.total, 700 * 3);
  r = await req('/api/orders', { method: 'POST', body: { items: [{ id: 'more-d3-softgel', qty: 1 }], customer: { name: 'B', phone: '03001234567', address: 'House 2, Loralai' } } });
  assert.equal((await r.json()).id, 'LM-1002');
  // Bots that fill the hidden field get a quiet success and nothing is saved.
  r = await req('/api/orders', { method: 'POST', body: { website: 'spam', items: [{ id: 'more-d3-softgel', qty: 1 }], customer: { name: 'x', phone: '03001234567', address: 'xxxxxxx' } } });
  assert.equal(r.status, 201);
  const orders = JSON.parse(fs.readFileSync(path.join(dataDir, 'orders.json'), 'utf8'));
  assert.equal(orders.length, 2);
  // Limit is 4 per window in this test app (2 used above, 2 more allowed).
  for (let i = 0; i < 2; i++) {
    r = await req('/api/orders', { method: 'POST', body: { items: [{ id: 'more-d3-softgel', qty: 1 }], customer: { name: 'C', phone: '03001234567', address: 'House 3, Loralai' } } });
    assert.equal(r.status, 201);
  }
  r = await req('/api/orders', { method: 'POST', body: { items: [{ id: 'more-d3-softgel', qty: 1 }], customer: { name: 'C', phone: '03001234567', address: 'House 3, Loralai' } } });
  assert.equal(r.status, 429);
  assert.ok(r.headers.get('retry-after'));
});

test('two orders at the same moment both get saved with different numbers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-race-'));
  const a = await start(dir);
  const url = `http://127.0.0.1:${a.server.address().port}`;
  const one = () => fetch(url + '/api/orders', { method: 'POST', headers: { 'content-type': 'application/json', origin: url },
    body: JSON.stringify({ items: [{ id: 'more-d3-softgel', qty: 1 }], customer: { name: 'R', phone: '03001234567', address: 'Race street' } }) }).then((r) => r.json());
  const res = await Promise.all([one(), one(), one(), one()]);
  assert.deepEqual(res.map((x) => x.id).sort(), ['LM-1001', 'LM-1002', 'LM-1003', 'LM-1004']);
  await a.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('changes from other websites are refused (CSRF)', async () => {
  const r = await req('/api/orders', { method: 'POST', origin: 'https://evil.example', body: { items: [] } });
  assert.equal(r.status, 403);
  const r2 = await req('/api/admin/login', { method: 'POST', origin: null, body: { password: PASSWORD } });
  assert.equal(r2.status, 403, 'no Origin or Referer is refused');
  const r3 = await fetch(base + '/api/orders', { method: 'POST', headers: { origin: base, 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(r3.status, 415, 'only JSON bodies are accepted');
});

test('admin endpoints need a login', async () => {
  for (const [m, p] of [['GET', '/api/admin/orders'], ['GET', '/api/admin/data'], ['POST', '/api/admin/products'], ['PUT', '/api/admin/store'], ['GET', '/api/admin/orders.csv']]) {
    const r = await req(p, { method: m, body: m === 'GET' ? undefined : {} });
    assert.equal(r.status, 401, `${m} ${p}`);
  }
  const me = await (await req('/api/admin/me')).json();
  assert.deepEqual(me, { admin: false, enabled: true });
});

test('login: wrong passwords are limited, the cookie is httpOnly and strict', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-login-'));
  const a = await start(dir);
  const url = `http://127.0.0.1:${a.server.address().port}`;
  const tryPw = (pw) => fetch(url + '/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: url }, body: JSON.stringify({ password: pw }) });
  for (let i = 0; i < 3; i++) assert.equal((await tryPw('nope')).status, 401);
  assert.equal((await tryPw(PASSWORD)).status, 429, 'locked after 3 wrong tries (test setting)');
  await a.close();
  fs.rmSync(dir, { recursive: true, force: true });

  const r = await req('/api/admin/login', { method: 'POST', body: { password: PASSWORD } });
  const c = r.headers.get('set-cookie');
  assert.match(c, /HttpOnly/);
  assert.match(c, /SameSite=Strict/);
  const sessions = fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8');
  assert.ok(!sessions.includes(c.split(';')[0].split('=')[1]), 'raw session token is not stored');
});

test('products: add, edit, reorder, validate and delete (photos are cleaned up)', async () => {
  const cookie = await login();
  // Upload: bytes must really be an image
  let r = await req('/api/admin/upload', { method: 'POST', cookie, body: { name: 'x', full: 'data:image/jpeg;base64,' + Buffer.from('<?php echo 1; ?>').toString('base64') } });
  assert.equal(r.status, 400);
  r = await req('/api/admin/upload', { method: 'POST', cookie, body: { name: 'Test Syrup', full: tinyWebp(), small: tinyWebp(), share: tinyJpeg() } });
  assert.equal(r.status, 201);
  const { path: img } = await r.json();
  assert.match(img, /^uploads\/test-syrup-[a-f0-9]{6}\.webp$/);
  const stem = img.slice(8, -5);
  for (const f of [`${stem}.webp`, `${stem}-sm.webp`, `${stem}-og.jpg`]) assert.ok(fs.existsSync(path.join(dataDir, 'uploads', f)), f);

  r = await req('/api/admin/products', { method: 'POST', cookie, body: { name: 'Test Syrup', brand: 'Brand', size: '120 ml', category: 'baby', mrp: '500', price: '380', images: [img, '../../etc/passwd'], featured: true } });
  assert.equal(r.status, 201);
  const p = await r.json();
  assert.equal(p.id, 'test-syrup');
  assert.deepEqual(p.images, [img]);
  assert.equal(p.price, 380);

  r = await req('/api/admin/products', { method: 'POST', cookie, body: { name: 'Test Syrup', category: 'nope', mrp: 100, price: 200 } });
  assert.equal(r.status, 400, 'price above MRP is refused');
  r = await req('/api/admin/products', { method: 'POST', cookie, body: { name: 'Test Syrup', category: 'nope' } });
  const dup = await r.json();
  assert.equal(dup.id, 'test-syrup-2', 'same name gets a new id');
  assert.equal(dup.category, 'vitamins', 'unknown category falls back to the first one');

  const home = await (await req('/')).text();
  assert.match(home, /Test Syrup/);

  r = await req('/api/admin/products/test-syrup/move', { method: 'POST', cookie, body: { direction: 'down' } });
  assert.equal(r.status, 200);

  r = await req('/api/admin/products/test-syrup', { method: 'PUT', cookie, body: { ...p, price: 350, images: [] } });
  assert.equal((await r.json()).price, 350);
  assert.ok(!fs.existsSync(path.join(dataDir, 'uploads', `${stem}.webp`)), 'removed photo is deleted with its copies');
  assert.ok(!fs.existsSync(path.join(dataDir, 'uploads', `${stem}-sm.webp`)));

  r = await req('/api/admin/products/test-syrup', { method: 'DELETE', cookie });
  assert.equal(r.status, 200);
  r = await req('/api/admin/products/test-syrup-2', { method: 'DELETE', cookie });
  assert.equal(r.status, 200);
  r = await req('/api/admin/products/test-syrup', { method: 'DELETE', cookie });
  assert.equal(r.status, 404);
});

test('shop details: validated, and categories in use cannot be removed', async () => {
  const cookie = await login();
  const { store } = await (await req('/api/admin/data', { cookie })).json();
  let r = await req('/api/admin/store', { method: 'PUT', cookie, body: { ...store, whatsapp: '123' } });
  assert.equal(r.status, 400);
  r = await req('/api/admin/store', { method: 'PUT', cookie, body: { ...store, categories: store.categories.filter((c) => c.id !== 'baby') } });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /category you removed/);
  r = await req('/api/admin/store', { method: 'PUT', cookie, body: { ...store, whatsapp: '+92 335 5595811', categories: [...store.categories, { name: 'Diabetes care' }] } });
  assert.equal(r.status, 200);
  const saved = await r.json();
  assert.equal(saved.whatsapp, '923355595811');
  assert.ok(saved.categories.some((c) => c.id === 'diabetes-care'));
});

test('orders admin: list, status, CSV export (safe for Excel), delete', async () => {
  const cookie = await login();
  let r = await req('/api/orders', { method: 'POST', body: { items: [{ id: 'selco-glutared', qty: 1 }], customer: { name: '=HYPERLINK("x")', phone: '03001234567', address: 'Loralai bazaar' } } });
  assert.ok([201, 429].includes(r.status));
  const orders = await (await req('/api/admin/orders', { cookie })).json();
  assert.ok(orders.length >= 2);
  assert.ok(orders[0].id > orders[orders.length - 1].id, 'newest first');
  r = await req(`/api/admin/orders/${orders[0].id}`, { method: 'PATCH', cookie, body: { status: 'confirmed' } });
  assert.equal((await r.json()).status, 'confirmed');
  r = await req(`/api/admin/orders/${orders[0].id}`, { method: 'PATCH', cookie, body: { status: 'lost' } });
  assert.equal(r.status, 400);
  const raw = Buffer.from(await (await req('/api/admin/orders.csv', { cookie })).arrayBuffer());
  assert.deepEqual([...raw.subarray(0, 3)], [0xEF, 0xBB, 0xBF], 'starts with a UTF-8 mark so Excel shows Urdu correctly');
  const csv = raw.toString('utf8');
  assert.ok(csv.slice(1).startsWith('"Order"'));
  assert.ok(!csv.includes('"=HYPERLINK'), 'formula cells are neutralised');
  assert.ok(csv.includes('"Confirmed"'), 'status is written as a word');
  assert.match(csv, /"\d{4}-\d\d-\d\d \d\d:\d\d"/, 'date is plain Pakistan time, not a computer timestamp');
  r = await req(`/api/admin/orders/${orders[orders.length - 1].id}`, { method: 'DELETE', cookie });
  assert.equal(r.status, 200);
});

test('password change logs out other devices; sessions survive a restart', async () => {
  const oldCookie = await login();
  const keep = await login();
  let r = await req('/api/admin/password', { method: 'POST', cookie: keep, body: { current: 'wrong', next: 'new-password-456' } });
  assert.equal(r.status, 400);
  r = await req('/api/admin/password', { method: 'POST', cookie: keep, body: { current: PASSWORD, next: 'short' } });
  assert.equal(r.status, 400);
  r = await req('/api/admin/password', { method: 'POST', cookie: keep, body: { current: PASSWORD, next: 'new-password-456' } });
  assert.equal(r.status, 200);
  const fresh = r.headers.get('set-cookie').split(';')[0];
  assert.equal((await req('/api/admin/orders', { cookie: oldCookie })).status, 401, 'old devices are logged out');
  assert.equal((await req('/api/admin/orders', { cookie: fresh })).status, 200);

  // Restart on the same data folder: login still valid, new password kept even though ADMIN_PASSWORD is the old one.
  await app.close();
  app = await start(dataDir);
  base = `http://127.0.0.1:${app.server.address().port}`;
  assert.equal(app.authState, 'existing');
  assert.equal((await req('/api/admin/orders', { cookie: fresh })).status, 200);
  r = await req('/api/admin/login', { method: 'POST', body: { password: PASSWORD } });
  assert.equal(r.status, 401);
  r = await req('/api/admin/login', { method: 'POST', body: { password: 'new-password-456' } });
  assert.equal(r.status, 200);
});

test('a daily backup is kept of products and orders', () => {
  const day = new Date().toISOString().slice(0, 10);
  const dir = path.join(dataDir, 'backups', day);
  assert.ok(fs.existsSync(path.join(dir, 'products.json')));
  assert.ok(fs.existsSync(path.join(dir, 'orders.json')));
});

test('phone numbers typed with Urdu digits are saved as 0-9', () => {
  const { cleanOrder } = require('../lib/validate');
  const products = [{ id: 'a', name: 'A', price: 100, mrp: 120, inStock: true }];
  const o = cleanOrder({ items: [{ id: 'a', qty: 1 }], customer: { name: 'Ali', phone: '\u06F0\u06F3\u06F0\u06F0 \u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7', address: 'House 1, Loralai' } }, products);
  assert.equal(o.customer.phone, '0300 1234567');
});
