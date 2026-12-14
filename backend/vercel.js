// The Vercel handler. api/index.js (where Vercel looks for server code) just loads this file.
// vercel.json sends every request that is not a file in frontend/public/ here.
// Data lives in Upstash Redis (Vercel → Storage → Upstash for Redis), because Vercel does not
// keep files the server writes. See README → "Put it online with Vercel".
'use strict';
const path = require('node:path');
const { createApp } = require('./lib/app');
const { Kv } = require('./lib/kv');

const ROOT = path.join(__dirname, '..');
const FRONTEND = path.join(ROOT, 'frontend');
let ready = null;

function start() {
  const kv = Kv.fromEnv();
  if (!kv) return Promise.resolve(null);
  return createApp({
    publicDir: path.join(FRONTEND, 'public'),
    viewsDir: path.join(FRONTEND, 'views'),
    seedDir: path.join(__dirname, 'seed'),
    kv,
    adminPassword: process.env.ADMIN_PASSWORD || '',
    siteUrl: process.env.SITE_URL || '',
  });
}

const SETUP = `Loralai Mart is deployed, but its storage is not connected yet.

In Vercel: open this project → Storage → Create Database → "Upstash for Redis" (free) →
connect it to this project, then redeploy. Also add the environment variable ADMIN_PASSWORD.`;

module.exports = async (req, res) => {
  // vercel.json rewrites /anything to /api/index?__p=/anything. Put the real address back.
  const u = new URL(req.url, 'http://local');
  if (u.searchParams.has('__p')) {
    const real = u.searchParams.get('__p');
    u.searchParams.delete('__p');
    const qs = u.searchParams.toString();
    req.url = (real.startsWith('/') ? real : '/' + real) + (qs ? '?' + qs : '');
  }
  try {
    ready = ready || start().catch((e) => { ready = null; throw e; });
    const app = await ready;
    if (!app) {
      ready = null;
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(SETUP);
    }
    return await app.handler(req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('The shop could not start. Try again in a minute.');
  }
};
