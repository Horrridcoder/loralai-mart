'use strict';
// Storage for hosting on Vercel. Vercel does not keep files the server writes, so there the shop
// keeps its data in Upstash Redis (Vercel → Storage → "Upstash for Redis"), talking to its REST API
// with plain fetch. No packages. On a normal server the data folder (store.js) is used instead.
//
// Keys (all start with "lm:"):
//   lm:doc:<name>             products, store, orders, auth, sessions (JSON)
//   lm:backup:<day>:<name>    the state before the first save of each day, kept 30 days
//   lm:lock:<name>            short lock so two saves at once never lose an order
//   lm:file:<name>            an uploaded photo (base64); lm:files is a hash of name -> upload time
//   lm:rl:<kind>:<ip>         login and order rate limits
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');

const BACKED_UP = new Set(['products', 'store', 'orders']);
const KEEP_BACKUP_DAYS = 30;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Kv {
  constructor(url, token, prefix = 'lm:') {
    this.url = String(url).replace(/\/+$/, '');
    this.token = token;
    this.prefix = prefix;
  }

  // Vercel's Upstash integration adds KV_REST_API_URL and KV_REST_API_TOKEN.
  static fromEnv(env = process.env) {
    const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
    const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
    return url && token ? new Kv(url, token) : null;
  }

  key(k) { return this.prefix + k; }

  async _post(pathname, body) {
    let r;
    try {
      r = await fetch(this.url + pathname, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      throw Object.assign(new Error('The shop could not reach its storage. Try again in a moment.'), { status: 503, cause: e });
    }
    const data = await r.json().catch(() => null);
    if (!r.ok || !data || data.error) {
      throw Object.assign(new Error('Storage error: ' + ((data && data.error) || r.status)), { status: 503 });
    }
    return data;
  }

  async cmd(...args) { return (await this._post('', args.map(String))).result; }

  async pipe(cmds) {
    const out = await this._post('/pipeline', cmds.map((c) => c.map(String)));
    return out.map((x) => {
      if (x.error) throw Object.assign(new Error('Storage error: ' + x.error), { status: 503 });
      return x.result;
    });
  }
}

// Same interface as JsonStore: read, update (serialized read-modify-write), write, flush.
class KvStore {
  constructor(kv) {
    this.kv = kv;
    this.queue = Promise.resolve();
  }

  docKey(name) { return this.kv.key('doc:' + name); }

  async read(name, fallback) {
    const raw = await this.kv.cmd('GET', this.docKey(name));
    return raw == null ? structuredClone(fallback) : JSON.parse(raw);
  }

  update(name, fallback, fn) {
    return this._serial(() => this._locked(name, async () => {
      const raw = await this.kv.cmd('GET', this.docKey(name));
      const value = raw == null ? structuredClone(fallback) : JSON.parse(raw);
      const result = await fn(value);
      await this._save(name, value, raw);
      return result;
    }));
  }

  write(name, value) {
    return this._serial(() => this._locked(name, async () => {
      const raw = BACKED_UP.has(name) ? await this.kv.cmd('GET', this.docKey(name)) : null;
      await this._save(name, value, raw);
    }));
  }

  async _save(name, value, before) {
    const cmds = [];
    if (BACKED_UP.has(name) && before != null) {
      const day = new Date().toISOString().slice(0, 10);
      cmds.push(['SET', this.kv.key(`backup:${day}:${name}`), before, 'NX', 'EX', KEEP_BACKUP_DAYS * 86400]);
    }
    cmds.push(['SET', this.docKey(name), JSON.stringify(value)]);
    await this.kv.pipe(cmds);
  }

  // A lock in Redis, because on Vercel two copies of the server can run at the same moment.
  async _locked(name, fn) {
    const lock = this.kv.key('lock:' + name);
    const token = crypto.randomBytes(8).toString('hex');
    const giveUp = Date.now() + 10_000;
    while ((await this.kv.cmd('SET', lock, token, 'NX', 'PX', 15_000)) !== 'OK') {
      if (Date.now() > giveUp) throw Object.assign(new Error('The shop is busy saving. Try again in a moment.'), { status: 503 });
      await sleep(30 + Math.random() * 70);
    }
    try {
      return await fn();
    } finally {
      await this.kv.cmd('EVAL', "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, lock, token)
        .catch(() => {});
    }
  }

  _serial(run) {
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  flush() { return this.queue; }
}

// Uploaded photos live in Redis. The starting photos ship with the site (seed/uploads) and are read from there.
class KvFiles {
  constructor(kv, seedUploadsDir) {
    this.kv = kv;
    this.seedDir = seedUploadsDir;
    this.kind = 'kv';
  }

  async write(name, buf) {
    await this.kv.pipe([
      ['SET', this.kv.key('file:' + name), buf.toString('base64')],
      ['HSET', this.kv.key('files'), name, Date.now()],
    ]);
  }

  // The starting photos are checked first: that costs no storage request.
  async read(name) {
    if (this.seedDir) {
      try { return { buf: await fsp.readFile(path.join(this.seedDir, name)) }; } catch { /* not a starting photo */ }
    }
    const raw = await this.kv.cmd('GET', this.kv.key('file:' + name));
    return raw == null ? null : { buf: Buffer.from(raw, 'base64') };
  }

  async remove(name) {
    await this.kv.pipe([['DEL', this.kv.key('file:' + name)], ['HDEL', this.kv.key('files'), name]]);
  }

  async list() {
    const flat = (await this.kv.cmd('HGETALL', this.kv.key('files'))) || [];
    const out = [];
    for (let i = 0; i < flat.length; i += 2) out.push({ name: flat[i], mtimeMs: Number(flat[i + 1]) || 0 });
    return out;
  }
}

// Fixed-window counter in Redis, so the limit holds across every copy of the server.
class KvRateLimit {
  constructor(kv, kind, max, windowMs) {
    this.kv = kv; this.kind = kind; this.max = max; this.windowMs = windowMs;
  }
  k(key) { return this.kv.key(`rl:${this.kind}:${key}`); }
  async hit(key) {
    const n = await this.kv.cmd('INCR', this.k(key));
    if (n === 1) await this.kv.cmd('PEXPIRE', this.k(key), this.windowMs);
    return { ok: n <= this.max };
  }
  async blocked(key) { return Number(await this.kv.cmd('GET', this.k(key))) >= this.max; }
  async retryAfter(key) { return Math.max(1, Math.ceil(Number(await this.kv.cmd('PTTL', this.k(key))) / 1000)); }
  async clear(key) { await this.kv.cmd('DEL', this.k(key)); }
}

// First start on Vercel: copy the starting catalog into Redis once.
async function seedKv(kv, seedDir) {
  if (!seedDir) return false;
  if ((await kv.cmd('GET', kv.key('doc:products'))) != null) return false;
  const [store, products] = await Promise.all(['store.json', 'products.json'].map((f) => fsp.readFile(path.join(seedDir, f), 'utf8')));
  await kv.cmd('SET', kv.key('doc:store'), JSON.stringify(JSON.parse(store)), 'NX');
  return (await kv.cmd('SET', kv.key('doc:products'), JSON.stringify(JSON.parse(products)), 'NX')) === 'OK';
}

module.exports = { Kv, KvStore, KvFiles, KvRateLimit, seedKv };
