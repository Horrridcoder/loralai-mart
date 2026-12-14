'use strict';
// JSON file storage. Every change runs through one queue and is written to a temp file
// that is then renamed over the old one, so two saves at once can never lose an order
// or leave a half-written file. Products, shop details and orders get a daily backup.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const BACKED_UP = new Set(['products', 'store', 'orders']);
const KEEP_BACKUP_DAYS = 30;

class JsonStore {
  constructor(dir) {
    this.dir = dir;
    this.cache = new Map(); // name -> { mtimeMs, value }
    this.queue = Promise.resolve();
  }

  file(name) { return path.join(this.dir, name + '.json'); }

  async read(name, fallback) {
    const file = this.file(name);
    let st;
    try { st = await fsp.stat(file); } catch (e) {
      if (e.code === 'ENOENT') return structuredClone(fallback);
      throw e;
    }
    const hit = this.cache.get(name);
    if (hit && hit.mtimeMs === st.mtimeMs) return structuredClone(hit.value);
    const value = JSON.parse(await fsp.readFile(file, 'utf8'));
    this.cache.set(name, { mtimeMs: st.mtimeMs, value });
    return structuredClone(value);
  }

  // Serialized read-modify-write. fn may change `value` in place and/or return a result.
  update(name, fallback, fn) {
    const run = async () => {
      const value = await this.read(name, fallback);
      const result = await fn(value);
      await this._write(name, value);
      return result;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  write(name, value) {
    const run = () => this._write(name, value);
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async _write(name, value) {
    await fsp.mkdir(this.dir, { recursive: true });
    const file = this.file(name);
    const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    const fh = await fsp.open(tmp, 'w');
    try {
      await fh.writeFile(JSON.stringify(value, null, 1));
      await fh.sync();
    } finally { await fh.close(); }
    if (BACKED_UP.has(name)) await this._backup(name).catch((e) => console.error('backup failed:', e.message));
    await fsp.rename(tmp, file);
    const st = await fsp.stat(file);
    this.cache.set(name, { mtimeMs: st.mtimeMs, value: structuredClone(value) });
  }

  async _backup(name) {
    const day = new Date().toISOString().slice(0, 10);
    const dir = path.join(this.dir, 'backups', day);
    const target = path.join(dir, name + '.json');
    // The first save of each day copies the file as it was before that save,
    // so each backup folder holds the state at the end of the previous day.
    if (fs.existsSync(target) || !fs.existsSync(this.file(name))) return;
    await fsp.mkdir(dir, { recursive: true });
    await fsp.copyFile(this.file(name), target);
    const days = (await fsp.readdir(path.join(this.dir, 'backups'))).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    for (const old of days.slice(0, Math.max(0, days.length - KEEP_BACKUP_DAYS))) {
      await fsp.rm(path.join(this.dir, 'backups', old), { recursive: true, force: true });
    }
  }

  flush() { return this.queue; }
}

module.exports = { JsonStore };
