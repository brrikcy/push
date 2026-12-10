'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const A = require('./lib/auth');
const { open, defaultTarget } = require('./lib/db');
const { createApi, HttpError } = require('./lib/api');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
};
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

async function ensureAdmin(db) {
  if (await db.prepare("SELECT 1 FROM users WHERE role='admin'").get()) return null;
  const email = (process.env.ADMIN_EMAIL || 'admin@pmtool.local').toLowerCase();
  const fromEnv = !!process.env.ADMIN_PASSWORD;
  const password = process.env.ADMIN_PASSWORD || A.tempPassword(14);
  try {
    await db.prepare("INSERT INTO users(workspace_id,email,name,role,pw_hash,must_change,active,created_at) VALUES (NULL,?,?, 'admin',?,?,1,?)")
      .run(email, 'Administrator', A.hashPassword(password), 1, Date.now()); // always asked to choose their own password
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) return null; // another instance started at the same moment and created it
    throw e;
  }
  return { email, password, fromEnv };
}

/** The request handler, usable by Node's http server or as a serverless function (see api/index.js). */
function makeHandler(db, opts = {}) {
  const api = createApi(db, opts);
  const secureCookie = opts.secureCookie ?? process.env.COOKIE_SECURE === '1';
  const trustProxy = opts.trustProxy ?? process.env.TRUST_PROXY === '1';

  function send(res, status, body, headers = {}) {
    res.writeHead(status, {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': CSP,
      'Cache-Control': 'no-store',
      ...headers,
    });
    res.end(body);
  }
  const sendJson = (res, status, obj, headers) =>
    send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', ...headers });

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > 64 * 1024) { reject(new HttpError(413, 'Request is too large.')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try {
          const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
        } catch (e) { reject(new HttpError(400, 'Request body is not valid JSON.')); }
      });
      req.on('error', reject);
    });
  }

  function serveStatic(req, res, pathname) {
    // Share links and the root are all the same single-page app.
    let rel = pathname;
    if (rel === '/' || /^\/s\/[^/]+\/?$/.test(rel)) rel = '/index.html';
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    fs.readFile(file, (err, data) => {
      if (err) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
      const headers = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' };
      if (/^\/s\//.test(pathname)) headers['X-Robots-Tag'] = 'noindex';
      send(res, 200, req.method === 'HEAD' ? '' : data, headers);
    });
  }

  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    try {
      if (pathname === '/healthz') return send(res, 200, 'ok', { 'Content-Type': 'text/plain' });
      if (!pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { 'Content-Type': 'text/plain' });
        return serveStatic(req, res, pathname);
      }
      const method = req.method;
      if (method !== 'GET') {
        // Cross-site forms cannot send JSON, and a browser always names the origin of a cross-site write.
        const ct = String(req.headers['content-type'] || '');
        if (method !== 'DELETE' && !ct.startsWith('application/json')) throw new HttpError(415, 'Send JSON.');
        const origin = req.headers.origin;
        if (origin) {
          let ok = false;
          try { ok = new URL(origin).host === req.headers.host; } catch (e) { /* ignore */ }
          if (!ok) throw new HttpError(403, 'Cross-site request blocked.');
        }
      }
      const cookies = A.parseCookies(req.headers.cookie);
      const ctx = {
        req, res, method, pathname, query: Object.fromEntries(url.searchParams),
        body: method === 'GET' || method === 'DELETE' ? {} : await readBody(req),
        token: cookies.sid || null,
        // Behind a trusted proxy (Render, nginx) the real client is the first address in X-Forwarded-For.
        ip: (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '',
        setSession(token) {
          res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${A.SESSION_DAYS * 86400}${secureCookie ? '; Secure' : ''}`);
        },
        clearSession() {
          res.setHeader('Set-Cookie', `sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureCookie ? '; Secure' : ''}`);
        },
      };
      const out = await api.handle(ctx);
      if (out && out.__file) { // a download: the handler returns { __file: { type, name, data } }
        return send(res, 200, out.__file.data, {
          'Content-Type': out.__file.type, 'Content-Length': out.__file.data.length,
          'Content-Disposition': `attachment; filename="${out.__file.name.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
        });
      }
      sendJson(res, 200, out, res.getHeader('Set-Cookie') ? { 'Set-Cookie': res.getHeader('Set-Cookie') } : {});
    } catch (e) {
      if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
      console.error(e);
      sendJson(res, 500, { error: 'Something went wrong on the server.' });
    }
  };
}

const createServer = (db, opts) => http.createServer(makeHandler(db, opts));

module.exports = { createServer, makeHandler, ensureAdmin };

function announceAdmin(created) {
  if (!created) return;
  console.log('\nFirst run: an administrator account was created.');
  console.log('  Email:    ' + created.email);
  console.log('  Password: ' + (created.fromEnv ? '(the ADMIN_PASSWORD you set)' : created.password + '   (shown once)') + ' - you will be asked to choose a new one at first sign-in.');
}

if (require.main === module) {
  (async () => {
    const db = await open(defaultTarget());
    const created = await ensureAdmin(db);
    const port = Number(process.env.PORT) || 3000;
    const host = process.env.HOST || '127.0.0.1';
    createServer(db).listen(port, host, () => {
      console.log(`\nPush (daily task tracker) is running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
      announceAdmin(created);
      console.log('');
    });
  })().catch((e) => { console.error(e); process.exit(1); });
}

module.exports.announceAdmin = announceAdmin;
