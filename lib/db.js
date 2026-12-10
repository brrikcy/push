'use strict';
// Data layer. Talks to libSQL, which is SQLite: either a local file (development, Render, your own server)
// or a hosted Turso database (Vercel and other serverless hosts, where there is no disk to keep a file on).
// Every call is async. Statements look like node:sqlite's: db.prepare(sql).get / .all / .run.
const fs = require('fs');
const path = require('path');
const { createClient } = require('@libsql/client');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS workspaces (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER REFERENCES workspaces(id),
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','stakeholder','pm','member')),
  pw_hash TEXT NOT NULL,
  must_change INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  pm_id INTEGER NOT NULL REFERENCES users(id),
  share_token TEXT UNIQUE,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS project_members (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  added_at INTEGER, -- when they joined: the record starts here, so nobody is marked for days before they were on the team
  PRIMARY KEY (project_id, user_id)
);
CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  date TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  submitted_at INTEGER NOT NULL,
  first_submitted_at INTEGER, -- never changes, so editing an old day later still shows it was logged late
  UNIQUE (project_id, user_id, date)
);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  reviewer_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL CHECK (action IN ('approve','reject','remark')),
  remark TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS deadlines (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workspace_tags (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  label TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT 'slate',
  position INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (workspace_id, slug)
);
CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT NOT NULL,
  at INTEGER NOT NULL
);
-- Days a team member is away. Separate from day tags: one row per person per day, not tied to a project.
CREATE TABLE IF NOT EXISTS time_off (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('leave','holiday')),
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, date)
);
CREATE INDEX IF NOT EXISTS idx_time_off_date ON time_off(date);
CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts(key, at);
CREATE INDEX IF NOT EXISTS idx_entries_project_date ON entries(project_id, date);
CREATE INDEX IF NOT EXISTS idx_entries_status ON entries(project_id, status);
CREATE INDEX IF NOT EXISTS idx_reviews_entry ON reviews(entry_id);
CREATE INDEX IF NOT EXISTS idx_deadlines_project ON deadlines(project_id, date);
CREATE INDEX IF NOT EXISTS idx_users_workspace ON users(workspace_id);
CREATE INDEX IF NOT EXISTS idx_projects_workspace ON projects(workspace_id);
`;

const COLORS = ['cyan', 'violet', 'blue', 'amber', 'pink', 'green', 'slate', 'red', 'orange', 'teal'];
// What every new workspace starts with. The admin can rename, recolour, reorder or hide any of these.
const DEFAULT_TAGS = [
  ['office', 'In office', 'cyan'], ['wfh', 'WFH', 'blue'], ['site', 'On site', 'green'], ['half', 'Half day', 'amber'],
  ['sick', 'Sick', 'pink'], // leave and holidays are marked separately as time off, not as day tags
];
async function seedDefaultTags(db, workspaceId) {
  const ins = db.prepare('INSERT OR IGNORE INTO workspace_tags(workspace_id,slug,label,color,position,active) VALUES (?,?,?,?,?,1)');
  for (let i = 0; i < DEFAULT_TAGS.length; i++) {
    const [slug, label, color] = DEFAULT_TAGS[i];
    await ins.run(workspaceId, slug, label, color, i);
  }
}

/** Where the database lives: DATABASE_URL (libsql://... or file:...), else DB_FILE, else data/app.db. */
function defaultTarget() {
  return process.env.DATABASE_URL || process.env.DB_FILE || path.join(__dirname, '..', 'data', 'app.db');
}

function resolveUrl(spec) {
  if (spec === ':memory:') return spec;
  // Serverless hosts do better over plain HTTPS than a long-lived websocket.
  if (/^libsql:\/\//i.test(spec)) return 'https://' + spec.slice('libsql://'.length);
  if (/^(https?|wss?):\/\//i.test(spec)) return spec;
  const file = spec.replace(/^file:/i, '');
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  return 'file:' + file.replace(/\\/g, '/');
}

/** Turns a function that executes one statement into the prepare().get/all/run interface. */
function wrap(execute) {
  const rowsOf = (r) => r.rows.map((row) => { const o = {}; r.columns.forEach((c, i) => { o[c] = row[i]; }); return o; });
  return {
    prepare(sql) {
      const go = (args) => execute({ sql, args });
      return {
        all: async (...args) => rowsOf(await go(args)),
        get: async (...args) => rowsOf(await go(args))[0],
        run: async (...args) => {
          const r = await go(args);
          return { changes: r.rowsAffected, lastInsertRowid: Number(r.lastInsertRowid == null ? 0 : r.lastInsertRowid) };
        },
      };
    },
  };
}

async function addColumn(db, table, column, ddl) {
  const cols = await db.prepare('PRAGMA table_info(' + table + ')').all();
  if (!cols.some((c) => c.name === column)) await db.prepare('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + ddl).run();
}

async function open(spec = defaultTarget(), { authToken = process.env.DATABASE_AUTH_TOKEN } = {}) {
  const client = createClient({ url: resolveUrl(spec), authToken: authToken || undefined });
  const db = wrap((stmt) => client.execute(stmt));
  /** Run fn in a transaction. Use the handle it is given (not db) for every statement inside. */
  db.tx = async (fn) => {
    const t = await client.transaction('write');
    try {
      const out = await fn(wrap((stmt) => t.execute(stmt)));
      await t.commit();
      return out;
    } catch (e) {
      try { await t.rollback(); } catch (_) { /* already closed */ }
      throw e;
    } finally {
      t.close();
    }
  };
  db.close = () => client.close();
  await client.executeMultiple(SCHEMA);
  // Databases created before the team record existed get its two columns. (Their old rows stay NULL, which the code reads as "unknown".)
  await addColumn(db, 'project_members', 'added_at', 'INTEGER');
  await addColumn(db, 'entries', 'first_submitted_at', 'INTEGER');
  // Workspaces made before tags were configurable get the default set.
  const bare = await db.prepare('SELECT id FROM workspaces WHERE id NOT IN (SELECT workspace_id FROM workspace_tags)').all();
  for (const w of bare) await seedDefaultTags(db, w.id);
  return db;
}

const tx = (db, fn) => db.tx(fn);

module.exports = { open, tx, seedDefaultTags, defaultTarget, COLORS, DEFAULT_TAGS };
