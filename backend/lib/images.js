'use strict';
// Product photos. The admin page shrinks each photo in the browser and sends three sizes:
// full (shop and product page), small (product grid on phones) and a JPEG share image
// (WhatsApp/Facebook link previews). The server checks the file bytes really are an image.
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { slugify, badRequest } = require('./validate');

const LIMITS = { full: 3_000_000, small: 800_000, share: 800_000 };

function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function decode(dataUrl, limit) {
  const m = /^data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > limit) throw Object.assign(new Error('This photo is too large even after shrinking. Try another photo.'), { status: 413 });
  const kind = sniff(buf);
  if (!kind) throw badRequest('That file is not a JPG, PNG or WebP photo.');
  return { buf, ext: kind };
}

// Photos in the data folder (normal server). KvFiles in kv.js is the Vercel version.
class DiskFiles {
  constructor(dir) { this.dir = dir; this.kind = 'disk'; }
  async write(name, buf) {
    await fsp.mkdir(this.dir, { recursive: true });
    await fsp.writeFile(path.join(this.dir, name), buf);
  }
  async remove(name) { await fsp.unlink(path.join(this.dir, name)).catch(() => {}); }
  async list() {
    let names;
    try { names = await fsp.readdir(this.dir); } catch { return []; }
    const out = [];
    for (const n of names) {
      if (n.startsWith('.')) continue;
      const st = await fsp.stat(path.join(this.dir, n)).catch(() => null);
      if (st && st.isFile()) out.push({ name: n, mtimeMs: st.mtimeMs });
    }
    return out;
  }
}

async function saveUpload(files, body) {
  const full = decode(body.full, LIMITS.full);
  if (!full) throw badRequest('Choose a JPG, PNG or WebP photo.');
  const small = decode(body.small, LIMITS.small);
  const share = decode(body.share, LIMITS.share);
  const base = `${slugify(String(body.name || 'photo')).slice(0, 40)}-${crypto.randomBytes(3).toString('hex')}`;
  await files.write(`${base}.${full.ext}`, full.buf);
  if (small && small.ext === full.ext) await files.write(`${base}-sm.${full.ext}`, small.buf);
  if (share && share.ext === 'jpg') await files.write(`${base}-og.jpg`, share.buf);
  return `uploads/${base}.${full.ext}`;
}

// All files that belong to one stored image path (full, small, share).
function familyOf(imagePath) {
  const name = path.basename(imagePath);
  const m = /^(.*)\.([a-z0-9]+)$/i.exec(name);
  if (!m) return [name];
  return [name, `${m[1]}-sm.${m[2]}`, `${m[1]}-og.jpg`];
}

async function removeImages(files, imagePaths, stillUsed) {
  for (const img of imagePaths) {
    if (stillUsed.has(img)) continue;
    for (const f of familyOf(img)) await files.remove(f).catch(() => {});
  }
}

// Photos uploaded but never saved with a product (the form was closed) are removed after a day.
async function sweepOrphans(files, products, olderThanMs = 86400_000) {
  const keep = new Set(products.flatMap((p) => (p.images || []).flatMap(familyOf)));
  let removed = 0;
  for (const f of await files.list()) {
    if (keep.has(f.name)) continue;
    if (Date.now() - f.mtimeMs > olderThanMs) {
      await files.remove(f.name).catch(() => {});
      removed++;
    }
  }
  return removed;
}

module.exports = { sniff, decode, saveUpload, removeImages, sweepOrphans, familyOf, DiskFiles };
