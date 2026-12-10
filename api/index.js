'use strict';
// Vercel entry point. vercel.json sends every /api/* request (and /healthz) here; the page itself is served
// as static files from public/. The database is hosted (Turso), configured with DATABASE_URL and
// DATABASE_AUTH_TOKEN, because a serverless function has no disk that survives between requests.
const { open } = require('../lib/db');
const { makeHandler, ensureAdmin, announceAdmin } = require('../server');

let ready = null;
function init() {
  if (!ready) {
    ready = (async () => {
      if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set. See README, "Deploy on Vercel".');
      const db = await open(process.env.DATABASE_URL);
      announceAdmin(await ensureAdmin(db));
      return makeHandler(db, { secureCookie: true, trustProxy: true });
    })();
    ready.catch(() => { ready = null; }); // try again on the next request instead of caching a failure
  }
  return ready;
}

module.exports = async (req, res) => {
  try {
    const handler = await init();
    return await handler(req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    res.end(JSON.stringify({ error: 'The server is not set up correctly. Check the deployment logs.' }));
  }
};
