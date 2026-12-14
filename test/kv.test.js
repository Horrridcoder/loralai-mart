'use strict';
// The Vercel setup: data in Upstash Redis. A small fake of Upstash's REST API stands in for it,
// and two copies of the shop share it, the way Vercel can run two copies at once.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { createApp } = require('../lib/app');
const { Kv } = require('../lib/kv');

const ROOT = path.join(__dirname, '..', '..');
const PASSWORD = 'test-password-123';
const TOKEN = 'fake-token';
const quiet = { log() {}, error() {} };

// ---------- fake Upstash Redis (REST) ----------
function fakeRedis() {
  const data = new Map(); // key -> { v, exp }
  const alive = (k) => {
    const e = data.get(k);
    if (e && e.exp && e.exp <= Date.now()) { data.delete(k); return undefined; }
    return e;
  };
  const run = ([c, ...a]) => {
    c = c.toUpperCase();
    if (c === 'GET') { const e = alive(a[0]); return e ? e.v : null; }
    if (c === 'SET') {
      const [k, v, ...opts] = a;
      let nx = false; let exp = 0;
      for (let i = 0; i < opts.length; i++) {
        const o = opts[i].toUpperCase();
        if (o === 'NX') nx = true;
        if (o === 'EX') exp = Date.now() + Number(opts[++i]) * 1000;
        if (o === 'PX') exp = Date.now() + Number(opts[++i]);
      }
      if (nx && alive(k)) return null;
      data.set(k, { v, exp });
      return 'OK';
    }
    if (c === 'DEL') { let n = 0; for (const k of a) if (data.delete(k)) n++; return n; }
    if (c === 'INCR') { const e = alive(a[0]); const n = (e ? Number(e.v) : 0) + 1; data.set(a[0], { v: String(n), exp: e ? e.exp : 0 }); return n; }
    if (c === 'PEXPIRE') { const e = alive(a[0]); if (!e) return 0; e.exp = Date.now() + Number(a[1]); return 1; }
    if (c === 'PTTL') { const e = alive(a[0]); if (!e) return -2; return e.exp ? e.exp - Date.now() : -1; }
    if (c === 'HSET') { const e = alive(a[0]) || { v: {}, exp: 0 }; e.v[a[1]] = a[2]; data.set(a[0], e); return 1; }
    if (c === 'HDEL') { const e = alive(a[0]); if (!e) return 0; delete e.v[a[1]]; return 1; }
    if (c === 'HGETALL') { const e = alive(a[0]); return e ? Object.entries(e.v).flat() : []; }
    if (c === 'EVAL') { // only the compare-and-delete used to release a lock
      const [, , key, token] = a;
      const e = alive(key);
      if (e && e.v === token) { data.delete(key); return 1; }
      return 0;
    }
    throw new Error('ERR unknown command ' + c);
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (req.headers.authorization !== 'Bearer ' + TOKEN) { res.writeHead(401); return res.end('{"error":"Unauthorized"}'); }
      const send = (x) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(x)); };
      const one = (cmd) => { try { return { result: run(cmd) }; } catch (e) { return { error: e.message }; } };
      const parsed = JSON.parse(body);
      // A tiny delay makes overlapping saves likely, which is what the lock must handle.
      setTimeout(() => send(req.url === '/pipeline' ? parsed.map(one) : one(parsed)), 2);
    });
  });
  return { server, data };
}

let redis; let redisUrl; let a; let b; let baseA; let baseB;

async function shop(opts = {}) {
  const app = await createApp({
    publicDir: path.join(ROOT, 'frontend', 'public'), viewsDir: path.join(ROOT, 'frontend', 'views'), seedDir: path.join(ROOT, 'backend', 'seed'),
    kv: new Kv(redisUrl, TOKEN), adminPassword: PASSWORD, log: quiet, ordersPerWindow: 50, loginAttempts: 3, ...opts,
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  return { app, base: `http://127.0.0.1:${app.server.address().port}` };
}

before(async () => {
  redis = fakeRedis();
  await new Promise((r) => redis.server.listen(0, '127.0.0.1', r));
  redisUrl = `http://127.0.0.1:${redis.server.address().port}`;
  ({ app: a, base: baseA } = await shop());
  ({ app: b, base: baseB } = await shop());
});
after(async () => {
  await a.close(); await b.close();
  await new Promise((r) => redis.server.close(r));
});

function req(base, p, { method = 'GET', body, cookie } = {}) {
  const h = {};
  if (body !== undefined) h['content-type'] = 'application/json';
  if (cookie) h.cookie = cookie;
  if (method !== 'GET') h.origin = base;
  return fetch(base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
}
async function login(base) {
  const r = await req(base, '/api/admin/login', { method: 'POST', body: { password: PASSWORD } });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
}

test('first start copies the catalog into Redis once; both copies see it', async () => {
  assert.equal(a.seeded, true);
  assert.equal(b.seeded, false, 'the second copy must not overwrite it');
  const products = await (await req(baseB, '/api/products')).json();
  assert.equal(products.length, 24);
  const html = await (await req(baseA, '/')).text();
  assert.match(html, /DK-1000 Chewable Tablets/);
});

test('starting photos are served from the site files, with a long cache', async () => {
  const r = await req(baseA, '/uploads/dk-1000-chewable-1-sm.webp');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/webp');
  assert.match(r.headers.get('cache-control'), /s-maxage=2592000/);
  assert.equal((await req(baseA, '/uploads/nope-1.webp')).status, 404);
});

test('orders sent to two copies at the same moment all get different numbers', async () => {
  const send = (base, i) => req(base, '/api/orders', { method: 'POST',
    body: { items: [{ id: 'more-d3-softgel', qty: 1 }], customer: { name: 'R' + i, phone: '03001234567', address: 'House ' + i + ', Loralai' } } })
    .then((r) => r.json());
  const out = await Promise.all(Array.from({ length: 10 }, (_, i) => send(i % 2 ? baseA : baseB, i)));
  const ids = out.map((o) => o.id);
  assert.equal(new Set(ids).size, 10, 'no two orders share a number: ' + ids.join(' '));
  const cookie = await login(baseA);
  const orders = await (await req(baseB, '/api/admin/orders', { cookie })).json();
  assert.equal(orders.length, 10, 'no order was lost');
});

test('a login works on both copies and survives a restart', async () => {
  const cookie = await login(baseA);
  assert.equal((await (await req(baseB, '/api/admin/me', { cookie })).json()).admin, true);
  const { app: c, base: baseC } = await shop();
  assert.equal((await (await req(baseC, '/api/admin/me', { cookie })).json()).admin, true);
  await c.close();
});

test('uploaded photos are stored in Redis, served, and removed with their product', async () => {
  const cookie = await login(baseA);
  const webp = 'data:image/webp;base64,' + Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ' + 'x'.repeat(40), 'latin1').toString('base64');
  const jpeg = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]).toString('base64');
  const up = await (await req(baseA, '/api/admin/upload', { method: 'POST', cookie, body: { name: 'Zinc', full: webp, small: webp, share: jpeg } })).json();
  assert.match(up.path, /^uploads\/zinc-[a-f0-9]{6}\.webp$/);
  const name = up.path.slice('uploads/'.length);
  let r = await req(baseB, '/uploads/' + name);
  assert.equal(r.status, 200, 'the other copy serves it too');
  assert.equal(r.headers.get('content-type'), 'image/webp');
  assert.equal((await req(baseB, '/uploads/' + name.replace('.webp', '-og.jpg'))).headers.get('content-type'), 'image/jpeg');

  const p = await (await req(baseA, '/api/admin/products', { method: 'POST', cookie,
    body: { name: 'Zinc Test', category: 'vitamins', mrp: 500, price: 400, images: [up.path], inStock: true } })).json();
  r = await req(baseB, '/api/admin/products/' + p.id, { method: 'DELETE', cookie });
  assert.equal(r.status, 200);
  assert.equal((await req(baseA, '/uploads/' + name)).status, 404);
  assert.equal(redis.data.has('lm:file:' + name), false);
});

test('wrong passwords are limited across copies', async () => {
  const { app: c, base: baseC } = await shop({ loginAttempts: 3 });
  for (let i = 0; i < 3; i++) await req(i % 2 ? baseA : baseC, '/api/admin/login', { method: 'POST', body: { password: 'wrong-' + i } });
  const r = await req(baseB, '/api/admin/login', { method: 'POST', body: { password: PASSWORD } });
  assert.equal(r.status, 429);
  await c.close();
  for (const k of [...redis.data.keys()]) if (k.startsWith('lm:rl:login')) redis.data.delete(k);
});

test('a daily backup of products is kept before changes', async () => {
  const day = new Date().toISOString().slice(0, 10);
  assert.ok(redis.data.has(`lm:backup:${day}:products`));
  assert.ok(redis.data.has(`lm:backup:${day}:orders`));
});

test('the Vercel entry point restores the real address and explains missing storage', async () => {
  const entry = require('../../api/index.js');
  const srv = http.createServer(entry);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const saved = { url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN };
  try {
    delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
    let r = await fetch(base + '/api/index?__p=/');
    assert.equal(r.status, 503);
    assert.match(await r.text(), /Upstash for Redis/);

    process.env.KV_REST_API_URL = redisUrl; process.env.KV_REST_API_TOKEN = TOKEN;
    r = await fetch(base + '/api/index?__p=/p/dk-1000-chewable');
    assert.equal(r.status, 200);
    assert.match(await r.text(), /<title>DK-1000 Chewable Tablets, 30 tablets/);
    r = await fetch(base + '/api/index?__p=/&c=skin');
    assert.match(await r.text(), /<title>Skin care \|/);
    r = await fetch(base + '/api/index?__p=/api/products');
    assert.equal((await r.json()).length, 24);
  } finally {
    if (saved.url) process.env.KV_REST_API_URL = saved.url; else delete process.env.KV_REST_API_URL;
    if (saved.token) process.env.KV_REST_API_TOKEN = saved.token; else delete process.env.KV_REST_API_TOKEN;
    await new Promise((r) => srv.close(r));
  }
});
