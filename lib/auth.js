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

async function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = Date.now() + SESSION_DAYS * 864e5;
  await db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  await db.prepare('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?,?,?)').run(sha256(token), userId, expires);
  return token;
}

async function userFromToken(db, token) {
  if (!token) return null;
  return (await db.prepare(
    `SELECT u.*, w.name AS workspace_name FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN workspaces w ON w.id = u.workspace_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`
  ).get(sha256(token), Date.now())) || null;
}

async function destroySession(db, token) {
  if (token) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

async function destroyUserSessions(db, userId, exceptToken) {
  if (exceptToken) await db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, sha256(exceptToken));
  else await db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

/**
 * Counts failed logins per key (client address + email) so a password cannot be guessed at speed.
 * Kept in the database rather than in memory so it still works when the host runs several instances.
 */
function makeLimiter(db, max = 8, windowMs = 15 * 60 * 1000) {
  const id = (key) => sha256('login|' + key);
  return {
    async blocked(key) {
      const row = await db.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE key=? AND at>?').get(id(key), Date.now() - windowMs);
      return row.n >= max;
    },
    async fail(key) {
      await db.prepare('INSERT INTO login_attempts(key, at) VALUES (?,?)').run(id(key), Date.now());
      await db.prepare('DELETE FROM login_attempts WHERE at<?').run(Date.now() - windowMs);
    },
    async clear(key) { await db.prepare('DELETE FROM login_attempts WHERE key=?').run(id(key)); },
  };
}

module.exports = {
  hashPassword, verifyPassword, DUMMY_HASH, tempPassword, createSession, userFromToken,
  destroySession, destroyUserSessions, parseCookies, makeLimiter, SESSION_DAYS,
};
