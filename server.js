// Loralai Mart: shop + admin server. No dependencies, Node.js 18 or newer.
//
//   ADMIN_PASSWORD="at-least-8-characters" npm start      (from the project folder)
//
// Environment:
//   PORT            port to listen on (default 3000)
//   ADMIN_PASSWORD  sets the admin password on the first start only; change it later in the admin
//   DATA_DIR        where products, orders, photos and backups are kept (default backend/data)
//   SITE_URL        public address, e.g. https://loralaimart.pk (used in link previews and the sitemap)
//   KV_REST_API_URL + KV_REST_API_TOKEN   use Upstash Redis instead of the data folder (this is what Vercel uses)
'use strict';
const path = require('node:path');
const { createApp } = require('./lib/app');
const { Kv } = require('./lib/kv');

const FRONTEND = path.join(__dirname, '..', 'frontend');

async function main() {
  const app = await createApp({
    publicDir: path.join(FRONTEND, 'public'),
    viewsDir: path.join(FRONTEND, 'views'),
    kv: Kv.fromEnv(),
    seedDir: path.join(__dirname, 'seed'),
    dataDir: path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data')),
    adminPassword: process.env.ADMIN_PASSWORD || '',
    siteUrl: process.env.SITE_URL || '',
  });
  const port = Number(process.env.PORT) || 3000;
  app.server.listen(port, () => {
    console.log(`Loralai Mart is running: http://localhost:${port}`);
    if (Kv.fromEnv()) console.log('Storage: Upstash Redis (KV_REST_API_URL is set).');
    if (app.seeded) console.log('First start: the starting products and photos were copied into the data folder.');
    if (app.authState === 'created') console.log('Admin password saved. Log in at /admin. You can change it there.');
    if (app.authState === 'disabled') console.log('Admin is off: start once with ADMIN_PASSWORD="..." to set a password.');
  });

  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} received, finishing saves and stopping.`);
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
