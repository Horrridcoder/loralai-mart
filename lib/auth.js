'use strict';
// Admin password (scrypt hash) and login sessions. Sessions are stored by the SHA-256 of
// their token, so the sessions file on disk cannot be used to log in.
const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1 };
const KEYLEN = 64;
const SESSION_DAYS = 30;
const MIN_PASSWORD = 8;

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(String(password), salt, KEYLEN, { ...SCRYPT, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(String(password), Buffer.from(saltB64, 'base64'), expected.length,
    { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(actual, expected);
}

const tokenHash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

class Auth {
  constructor(db) { this.db = db; }

  // First run: create the password from ADMIN_PASSWORD. Later runs keep the saved one,
  // so a password changed in the admin is not overwritten by the environment variable.
  async init(initialPassword) {
    const auth = await this.db.read('auth', null);
    if (auth && auth.passwordHash) return 'existing';
    if (!initialPassword) return 'disabled';
    if (String(initialPassword).length < MIN_PASSWORD) throw new Error(`ADMIN_PASSWORD must be at least ${MIN_PASSWORD} characters.`);
    await this.db.write('auth', { passwordHash: await hashPassword(initialPassword), updatedAt: new Date().toISOString() });
    return 'created';
  }

  async enabled() {
    const auth = await this.db.read('auth', null);
    return Boolean(auth && auth.passwordHash);
  }

  async checkPassword(password) {
    const auth = await this.db.read('auth', null);
    if (!auth || !auth.passwordHash) return false;
    return verifyPassword(password, auth.passwordHash);
  }

  async setPassword(password) {
    if (String(password).length < MIN_PASSWORD) throw Object.assign(new Error(`Use at least ${MIN_PASSWORD} characters.`), { status: 400 });
    const passwordHash = await hashPassword(password);
    await this.db.write('auth', { passwordHash, updatedAt: new Date().toISOString() });
    await this.db.write('sessions', {}); // log out every device
  }

  async createSession() {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    await this.db.update('sessions', {}, (s) => {
      for (const [k, v] of Object.entries(s)) if (v.exp < now) delete s[k];
      s[tokenHash(token)] = { exp: now + SESSION_DAYS * 86400_000, created: new Date(now).toISOString() };
    });
    return { token, maxAge: SESSION_DAYS * 86400 };
  }

  async validSession(token) {
    if (!token) return false;
    const s = await this.db.read('sessions', {});
    const v = s[tokenHash(token)];
    return Boolean(v && v.exp > Date.now());
  }

  async endSession(token) {
    if (!token) return;
    await this.db.update('sessions', {}, (s) => { delete s[tokenHash(token)]; });
  }
}

// Fixed-window counter per key (IP address), kept in memory.
class RateLimit {
  constructor(max, windowMs) { this.max = max; this.windowMs = windowMs; this.hits = new Map(); }
  hit(key) {
    const now = Date.now();
    let h = this.hits.get(key);
    if (!h || h.reset < now) { h = { n: 0, reset: now + this.windowMs }; this.hits.set(key, h); }
    h.n += 1;
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k);
    return { ok: h.n <= this.max, retryAfter: Math.ceil((h.reset - now) / 1000) };
  }
  blocked(key) {
    const h = this.hits.get(key);
    return Boolean(h && h.reset > Date.now() && h.n >= this.max);
  }
  retryAfter(key) {
    const h = this.hits.get(key);
    return h ? Math.max(1, Math.ceil((h.reset - Date.now()) / 1000)) : 1;
  }
  clear(key) { this.hits.delete(key); }
}

module.exports = { Auth, RateLimit, hashPassword, verifyPassword, MIN_PASSWORD };
