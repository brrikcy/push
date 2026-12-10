'use strict';
const crypto = require('crypto');

const SESSION_DAYS = 14;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return 's1$' + salt.toString('base64') + '$' + hash.toString('base64');
}

function verifyPassword(pw, stored) {
  try {
    const [v, saltB64, hashB64] = String(stored).split('$');
    if (v !== 's1') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(pw, Buffer.from(saltB64, 'base64'), expected.length);
    return crypto.timingSafeEqual(actual, expected);
  } catch (e) {
    return false;
  }
}

// Used so a login for an unknown email takes about as long as a real one.
const DUMMY_HASH = hashPassword('not-a-real-password');

// No look-alike characters (0/O, 1/l/I) so a temporary password can be read out loud.
const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function tempPassword(len = 10) {
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return out;
}

function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = Date.now() + SESSION_DAYS * 864e5;
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?,?,?)').run(sha256(token), userId, expires);
  return token;
}

function userFromToken(db, token) {
  if (!token) return null;
  return db.prepare(
    `SELECT u.*, w.name AS workspace_name FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN workspaces w ON w.id = u.workspace_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`
  ).get(sha256(token), Date.now()) || null;
}

function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

function destroyUserSessions(db, userId, exceptToken) {
  if (exceptToken) db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, sha256(exceptToken));
  else db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

/** Counts failed logins per key so a password cannot be guessed at speed. */
function makeLimiter(max = 8, windowMs = 15 * 60 * 1000) {
  const hits = new Map();
  return {
    blocked(key) {
      const h = hits.get(key);
      if (!h) return false;
      if (h.reset < Date.now()) { hits.delete(key); return false; }
      return h.count >= max;
    },
    fail(key) {
      const h = hits.get(key);
      if (!h || h.reset < Date.now()) hits.set(key, { count: 1, reset: Date.now() + windowMs });
      else h.count++;
    },
    clear(key) { hits.delete(key); },
  };
}

module.exports = {
  hashPassword, verifyPassword, DUMMY_HASH, tempPassword, createSession, userFromToken,
  destroySession, destroyUserSessions, parseCookies, makeLimiter, SESSION_DAYS,
};
