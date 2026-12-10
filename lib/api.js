'use strict';
const crypto = require('crypto');
const A = require('./auth');
const { seedDefaultTags, COLORS } = require('./db');
const R = require('./record');
const { buildReport } = require('./report');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const forbidden = (m = 'You do not have permission to do that.') => new HttpError(403, m);
const notFound = (m = 'Not found') => new HttpError(404, m);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function str(v, { field = 'Field', min = 0, max = 200 } = {}) {
  v = typeof v === 'string' ? v.trim() : '';
  if (v.length < min) throw bad(field + ' is required.');
  if (v.length > max) throw bad(field + ' is too long (max ' + max + ' characters).');
  return v;
}
function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
const needDate = (s, field = 'Date') => { if (!validDate(s)) throw bad(field + ' must be a valid date (YYYY-MM-DD).'); return s; };
const todayOf = (q) => (validDate(q && q.today) ? q.today : new Date().toISOString().slice(0, 10));
const intId = (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw notFound(); return n; };
const tzOf = (q) => { const n = Number(q && q.tzo); return Number.isInteger(n) && Math.abs(n) <= 840 ? n : 0; };
const dayShift = (date, n) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function createApi(db, { limiter = A.makeLimiter(db) } = {}) {
  const routes = [];
  function r(method, pattern, opts, fn) {
    if (typeof opts === 'function') { fn = opts; opts = {}; }
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:([a-z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, re, keys, opts, fn });
  }

  /* ---------- shared helpers ---------- */
  const publicUser = (u) => ({
    id: u.id, name: u.name, email: u.email, role: u.role, active: !!u.active,
    must_change: !!u.must_change, workspace_id: u.workspace_id, created_at: u.created_at,
  });
  const meOf = (u) => ({
    id: u.id, name: u.name, email: u.email, role: u.role, workspace_id: u.workspace_id,
    workspace_name: u.workspace_name || null, must_change: !!u.must_change,
  });

  async function createUser(h, { workspace_id, name, email, role, created_by }) {
    name = str(name, { field: 'Name', min: 1, max: 80 });
    email = str(email, { field: 'Email', min: 1, max: 200 }).toLowerCase();
    if (!EMAIL_RE.test(email)) throw bad('Enter a valid email address.');
    const temp = A.tempPassword();
    try {
      const info = await h.prepare(
        'INSERT INTO users(workspace_id,email,name,role,pw_hash,must_change,active,created_by,created_at) VALUES (?,?,?,?,?,1,1,?,?)'
      ).run(workspace_id, email, name, role, A.hashPassword(temp), created_by, Date.now());
      return { id: Number(info.lastInsertRowid), temp };
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) throw new HttpError(409, 'An account with that email already exists.');
      throw e;
    }
  }

  const tagsOf = async (workspaceId) => (await db.prepare(
    'SELECT slug, label, color, active FROM workspace_tags WHERE workspace_id=? ORDER BY position, id').all(workspaceId))
    .map((t) => ({ ...t, active: !!t.active }));

  async function loadProject(id) {
    const p = await db.prepare(
      `SELECT p.*, u.name AS pm_name, w.name AS workspace_name FROM projects p
         JOIN users u ON u.id = p.pm_id JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?`
    ).get(id);
    if (!p) throw notFound('Project not found.');
    return p;
  }
  /** Returns 'manager' | 'member' | 'viewer' for this user on this project, or throws 404. */
  async function projectMode(user, p) {
    if (user.role === 'admin') return 'manager';
    if (user.role === 'pm' && p.pm_id === user.id) return 'manager';
    if (user.role === 'stakeholder' && p.workspace_id === user.workspace_id) return 'viewer';
    if (user.role === 'member' &&
        await db.prepare('SELECT 1 FROM project_members WHERE project_id=? AND user_id=?').get(p.id, user.id)) return 'member';
    throw notFound('Project not found.');
  }
  async function managedProject(user, idParam) {
    const p = await loadProject(intId(idParam));
    if (await projectMode(user, p) !== 'manager') throw forbidden();
    return p;
  }
  const projectSummary = (p) => ({
    id: p.id, name: p.name, description: p.description, workspace_id: p.workspace_id,
    workspace_name: p.workspace_name, pm_id: p.pm_id, pm_name: p.pm_name, archived: !!p.archived,
  });

  const entryOut = (e, reviews, withDetail) => ({
    id: e.id, user_id: e.user_id, date: e.date, summary: e.summary,
    description: withDetail ? e.description : undefined,
    tags: JSON.parse(e.tags || '[]'), status: e.status, submitted_at: e.submitted_at,
    reviews: reviews || undefined,
  });

  /**
   * Entries, deadlines and the team record for a date range, filtered to what this kind of viewer may see.
   * `marks` is the status of every person on every day in the range, and `record` is each person's running totals.
   * Project managers see exact statuses. Teammates and stakeholders see "in review" for anyone else's pending or
   * returned day, so a remark or a rejection never shows outside the manager and the author. Public links get no
   * marks at all: they only ever show approved work.
   */
  async function buildCalendar(p, mode, userId, from, to, ctx = {}) {
    const withReviews = mode === 'manager' || mode === 'member';
    const withRecord = mode !== 'public';
    // These do not depend on each other, so fetch them together: each is a round trip to a hosted database.
    const [all, reviewRows, memberRows, deadlineRows, tags, timeOffRows, history, offHistory] = await Promise.all([
      db.prepare('SELECT * FROM entries WHERE project_id=? AND date BETWEEN ? AND ? ORDER BY date').all(p.id, from, to),
      withReviews ? db.prepare(
        `SELECT rv.entry_id, rv.action, rv.remark, rv.created_at, u.name AS reviewer
           FROM reviews rv JOIN users u ON u.id = rv.reviewer_id
          WHERE rv.entry_id IN (SELECT id FROM entries WHERE project_id=? AND date BETWEEN ? AND ?)
          ORDER BY rv.id`
      ).all(p.id, from, to) : [],
      db.prepare('SELECT user_id, added_at FROM project_members WHERE project_id=?').all(p.id),
      db.prepare('SELECT id, date, title, note, done FROM deadlines WHERE project_id=? ORDER BY date, id').all(p.id),
      tagsOf(p.workspace_id),
      withRecord ? db.prepare(
        `SELECT user_id, date, kind, note, created_at FROM time_off
          WHERE date BETWEEN ? AND ? AND user_id IN (SELECT user_id FROM project_members WHERE project_id=?) ORDER BY date`
      ).all(from, to, p.id) : [],
      withRecord ? db.prepare('SELECT user_id, date, status FROM entries WHERE project_id=?').all(p.id) : [],
      withRecord ? db.prepare('SELECT user_id, date, kind FROM time_off WHERE user_id IN (SELECT user_id FROM project_members WHERE project_id=?)').all(p.id) : [],
    ]);
    let rows;
    if (mode === 'manager') rows = all;
    else if (mode === 'member') rows = all.filter((e) => e.status === 'approved' || e.user_id === userId);
    else rows = all.filter((e) => e.status === 'approved');

    const reviewsBy = new Map();
    reviewRows.forEach((x) => {
      if (!reviewsBy.has(x.entry_id)) reviewsBy.set(x.entry_id, []);
      reviewsBy.get(x.entry_id).push({ action: x.action, remark: x.remark, created_at: x.created_at, reviewer: x.reviewer });
    });
    const entries = rows.map((e) => {
      const detail = mode !== 'public';
      const showReviews = mode === 'manager' || (mode === 'member' && e.user_id === userId);
      return entryOut(e, showReviews ? reviewsBy.get(e.id) || [] : undefined, detail);
    });

    const ids = new Set(memberRows.map((x) => x.user_id));
    entries.forEach((e) => ids.add(e.user_id));
    const users = ids.size
      ? await db.prepare('SELECT id, name FROM users WHERE id IN (' + [...ids].map(() => '?').join(',') + ') ORDER BY name COLLATE NOCASE').all(...ids)
      : [];
    const deadlines = deadlineRows.map((d) => ({ ...d, done: !!d.done }));

    const base = {
      project: projectSummary(p), mode, from, to, tags,
      deadlines: mode === 'public' ? deadlines.map((d) => ({ ...d, note: '' })) : deadlines,
    };
    if (!withRecord) return { ...base, members: users, entries, time_off: [], marks: [], record: [] };

    // ---- the record ----
    const today = ctx.today || new Date().toISOString().slice(0, 10), tzo = ctx.tzo || 0;
    const seen = (uid, status) => (mode === 'manager' || uid === userId ? status : status === 'rejected' ? 'pending' : status);
    const addedAt = new Map(memberRows.map((x) => [x.user_id, x.added_at]));
    const hist = new Map(), offHist = new Map(), firstAt = new Map();
    history.forEach((e) => {
      if (!hist.has(e.user_id)) hist.set(e.user_id, new Map());
      hist.get(e.user_id).set(e.date, seen(e.user_id, e.status));
    });
    offHistory.forEach((t) => {
      if (!offHist.has(t.user_id)) offHist.set(t.user_id, new Map());
      offHist.get(t.user_id).set(t.date, t.kind);
    });
    all.forEach((e) => firstAt.set(e.user_id + '_' + e.date, e.first_submitted_at));
    const offAt = new Map(timeOffRows.map((t) => [t.user_id + '_' + t.date, t.created_at]));

    const members = [], marks = [], record = [];
    for (const u of users) {
      const ent = hist.get(u.id) || new Map(), off = offHist.get(u.id) || new Map();
      // The record starts the day they joined, or their first entry if that is earlier. Older databases have no join date:
      // they start at the first entry, or today if there is none, rather than blaming people for days before this existed.
      const first = [...ent.keys()].sort()[0];
      const joined = addedAt.get(u.id) ? R.dateOfMs(addedAt.get(u.id)) : null;
      const since = [joined, first].filter(Boolean).sort()[0] || today;
      members.push({ id: u.id, name: u.name, since });
      record.push({ user_id: u.id, ...R.buildRecord({ since, today, entries: ent, offs: off }) });
      for (let d = from; d <= to; d = dayShift(d, 1)) {
        const status = R.dayStatus({ date: d, today, since, entry: ent.get(d), off: off.get(d) });
        if (!status) continue;
        const at = status === 'leave' || status === 'holiday' ? offAt.get(u.id + '_' + d) : firstAt.get(u.id + '_' + d);
        const mark = { user_id: u.id, date: d, status };
        if (R.isLate(d, at, tzo)) mark.late = true;
        marks.push(mark);
      }
    }
    // Only the manager and the person themself read the reason for a day off.
    const time_off = timeOffRows.map(({ created_at, ...t }) => ({ ...t, note: mode === 'manager' || t.user_id === userId ? t.note : '' }));
    return { ...base, members, entries, time_off, marks, record };
  }
  function rangeOf(q) {
    const from = needDate(q.from, 'From'), to = needDate(q.to, 'To');
    if (from > to || dayShift(from, 70) < to) throw bad('Date range is not valid.');
    return { from, to };
  }

  /* ---------- auth ---------- */
  r('POST', '/api/login', { public: true }, async (c) => {
    const email = str(c.body.email, { max: 200 }).toLowerCase();
    const pw = typeof c.body.password === 'string' ? c.body.password : '';
    const key = c.ip + '|' + email;
    if (await limiter.blocked(key)) throw new HttpError(429, 'Too many failed attempts. Wait 15 minutes and try again.');
    const u = await db.prepare('SELECT u.*, w.name AS workspace_name FROM users u LEFT JOIN workspaces w ON w.id=u.workspace_id WHERE u.email=?').get(email);
    const ok = A.verifyPassword(pw, u ? u.pw_hash : A.DUMMY_HASH) && u && u.active;
    if (!ok) { await limiter.fail(key); throw new HttpError(401, 'Incorrect email or password.'); }
    await limiter.clear(key);
    c.setSession(await A.createSession(db, u.id));
    return meOf(u);
  });
  r('POST', '/api/logout', { public: true }, async (c) => {
    await A.destroySession(db, c.token);
    c.clearSession();
    return { ok: true };
  });
  r('GET', '/api/me', async (c) => meOf(c.user));
  r('POST', '/api/password', async (c) => {
    const cur = typeof c.body.current === 'string' ? c.body.current : '';
    const next = typeof c.body.next === 'string' ? c.body.next : '';
    if (!A.verifyPassword(cur, c.user.pw_hash)) throw new HttpError(400, 'Your current password is not correct.');
    if (next.length < 8) throw bad('New password must be at least 8 characters.');
    if (next.length > 200) throw bad('New password is too long.');
    if (next === cur) throw bad('Choose a password you have not used for this account.');
    await db.prepare('UPDATE users SET pw_hash=?, must_change=0 WHERE id=?').run(A.hashPassword(next), c.user.id);
    await A.destroyUserSessions(db, c.user.id, c.token);
    return { ok: true };
  });

  /* ---------- workspaces and accounts ---------- */
  r('GET', '/api/workspaces', { roles: ['admin'] }, async () => ({
    workspaces: await db.prepare(
      `SELECT w.id, w.name, w.created_at,
              (SELECT COUNT(*) FROM users u WHERE u.workspace_id=w.id AND u.role='pm') AS pms,
              (SELECT COUNT(*) FROM users u WHERE u.workspace_id=w.id AND u.role='stakeholder') AS stakeholders,
              (SELECT COUNT(*) FROM users u WHERE u.workspace_id=w.id AND u.role='member') AS members,
              (SELECT COUNT(*) FROM projects p WHERE p.workspace_id=w.id) AS projects
         FROM workspaces w ORDER BY w.name COLLATE NOCASE`).all(),
  }));
  r('POST', '/api/workspaces', { roles: ['admin'] }, async (c) => {
    const name = str(c.body.name, { field: 'Workspace name', min: 1, max: 80 });
    try {
      const info = await db.prepare('INSERT INTO workspaces(name, created_at) VALUES (?,?)').run(name, Date.now());
      const id = Number(info.lastInsertRowid);
      await seedDefaultTags(db, id);
      return { id, name };
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) throw new HttpError(409, 'A workspace with that name already exists.');
      throw e;
    }
  });
  r('GET', '/api/workspaces/:id', { roles: ['admin'] }, async (c) => {
    const w = await db.prepare('SELECT id, name, created_at FROM workspaces WHERE id=?').get(intId(c.params.id));
    if (!w) throw notFound('Workspace not found.');
    return { workspace: w };
  });
  r('GET', '/api/workspaces/:id/users', { roles: ['admin', 'pm'] }, async (c) => {
    const id = intId(c.params.id);
    if (c.user.role === 'pm' && c.user.workspace_id !== id) throw forbidden();
    const rows = c.user.role === 'admin'
      ? await db.prepare("SELECT * FROM users WHERE workspace_id=? ORDER BY CASE role WHEN 'pm' THEN 1 WHEN 'stakeholder' THEN 2 ELSE 3 END, name COLLATE NOCASE").all(id)
      : await db.prepare("SELECT * FROM users WHERE workspace_id=? AND role='member' ORDER BY name COLLATE NOCASE").all(id);
    return { users: rows.map(publicUser) };
  });
  r('POST', '/api/users', { roles: ['admin', 'pm'] }, async (c) => {
    const role = c.body.role;
    let workspace_id;
    if (c.user.role === 'admin') {
      if (!['pm', 'stakeholder', 'member'].includes(role)) throw bad('Choose a role: project manager, stakeholder or team member.');
      workspace_id = intId(c.body.workspace_id);
      if (!await db.prepare('SELECT 1 FROM workspaces WHERE id=?').get(workspace_id)) throw notFound('Workspace not found.');
    } else {
      if (role !== 'member') throw forbidden('Project managers can only create team member accounts.');
      workspace_id = c.user.workspace_id;
    }
    const u = await createUser(db, { workspace_id, name: c.body.name, email: c.body.email, role, created_by: c.user.id });
    return { user: publicUser(await db.prepare('SELECT * FROM users WHERE id=?').get(u.id)), temp_password: u.temp };
  });
  async function managedUser(actor, idParam) {
    const t = await db.prepare('SELECT * FROM users WHERE id=?').get(intId(idParam));
    if (!t || t.id === actor.id) throw notFound('User not found.');
    if (actor.role === 'admin') { if (t.role === 'admin') throw forbidden(); return t; }
    if (actor.role === 'pm' && t.role === 'member' && t.workspace_id === actor.workspace_id) {
      // A manager looks after people they created or who work on one of their projects, not other managers' people.
      const theirs = t.created_by === actor.id || await db.prepare(
        'SELECT 1 FROM project_members m JOIN projects p ON p.id=m.project_id WHERE m.user_id=? AND p.pm_id=?').get(t.id, actor.id);
      if (theirs) return t;
    }
    throw notFound('User not found.');
  }
  r('PATCH', '/api/users/:id', { roles: ['admin', 'pm'] }, async (c) => {
    const t = await managedUser(c.user, c.params.id);
    if (typeof c.body.active !== 'boolean') throw bad('Nothing to change.');
    if (!c.body.active && t.role === 'pm' &&
        await db.prepare('SELECT 1 FROM projects WHERE pm_id=? AND archived=0').get(t.id)) {
      throw bad('This project manager still owns active projects. Archive them first.');
    }
    await db.prepare('UPDATE users SET active=? WHERE id=?').run(c.body.active ? 1 : 0, t.id);
    if (!c.body.active) await A.destroyUserSessions(db, t.id);
    return { user: publicUser(await db.prepare('SELECT * FROM users WHERE id=?').get(t.id)) };
  });
  r('POST', '/api/users/:id/reset-password', { roles: ['admin', 'pm'] }, async (c) => {
    const t = await managedUser(c.user, c.params.id);
    const temp = A.tempPassword();
    await db.prepare('UPDATE users SET pw_hash=?, must_change=1 WHERE id=?').run(A.hashPassword(temp), t.id);
    await A.destroyUserSessions(db, t.id);
    return { temp_password: temp };
  });

  /* ---------- day tags (set per workspace by the administrator) ---------- */
  const slugify = (label) => (label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'tag');
  const needColor = (v) => { if (!COLORS.includes(v)) throw bad('Choose one of the available colours.'); return v; };
  async function wsTags(idParam) {
    const id = intId(idParam);
    if (!await db.prepare('SELECT 1 FROM workspaces WHERE id=?').get(id)) throw notFound('Workspace not found.');
    return id;
  }
  r('GET', '/api/workspaces/:id/tags', { roles: ['admin'] }, async (c) => ({ tags: await tagsOf(await wsTags(c.params.id)), colors: COLORS }));
  r('POST', '/api/workspaces/:id/tags', { roles: ['admin'] }, async (c) => {
    const ws = await wsTags(c.params.id);
    const label = str(c.body.label, { field: 'Tag name', min: 1, max: 24 });
    const color = needColor(c.body.color || 'slate');
    const existing = await db.prepare('SELECT slug, label FROM workspace_tags WHERE workspace_id=?').all(ws);
    if (existing.length >= 30) throw bad('A workspace can have up to 30 tags. Hide ones you no longer need.');
    if (existing.some((t) => t.label.toLowerCase() === label.toLowerCase())) throw new HttpError(409, 'A tag with that name already exists.');
    let slug = slugify(label), n = 2;
    while (existing.some((t) => t.slug === slug)) slug = slugify(label).slice(0, 26) + '-' + n++;
    const pos = (await db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS p FROM workspace_tags WHERE workspace_id=?').get(ws)).p;
    await db.prepare('INSERT INTO workspace_tags(workspace_id,slug,label,color,position,active) VALUES (?,?,?,?,?,1)').run(ws, slug, label, color, pos);
    return { tags: await tagsOf(ws) };
  });
  r('PATCH', '/api/workspaces/:id/tags/:slug', { roles: ['admin'] }, async (c) => {
    const ws = await wsTags(c.params.id);
    const tag = await db.prepare('SELECT * FROM workspace_tags WHERE workspace_id=? AND slug=?').get(ws, c.params.slug);
    if (!tag) throw notFound('Tag not found.');
    const label = c.body.label === undefined ? tag.label : str(c.body.label, { field: 'Tag name', min: 1, max: 24 });
    const color = c.body.color === undefined ? tag.color : needColor(c.body.color);
    let active = tag.active;
    if (c.body.active !== undefined) {
      active = c.body.active ? 1 : 0;
      if (!active && tag.active &&
          (await db.prepare('SELECT COUNT(*) AS n FROM workspace_tags WHERE workspace_id=? AND active=1 AND slug<>?').get(ws, tag.slug)).n === 0) {
        throw bad('Keep at least one active tag. Team members must pick one when they submit.');
      }
    }
    if (label.toLowerCase() !== tag.label.toLowerCase() &&
        await db.prepare('SELECT 1 FROM workspace_tags WHERE workspace_id=? AND lower(label)=lower(?) AND slug<>?').get(ws, label, tag.slug)) {
      throw new HttpError(409, 'A tag with that name already exists.');
    }
    await db.tx(async (t) => {
      await t.prepare('UPDATE workspace_tags SET label=?, color=?, active=? WHERE id=?').run(label, color, active, tag.id);
      if (c.body.move === 'up' || c.body.move === 'down') {
        const list = (await t.prepare('SELECT id FROM workspace_tags WHERE workspace_id=? ORDER BY position, id').all(ws)).map((x) => x.id);
        const i = list.indexOf(tag.id), j = c.body.move === 'up' ? i - 1 : i + 1;
        if (j >= 0 && j < list.length) { [list[i], list[j]] = [list[j], list[i]]; }
        for (let pos = 0; pos < list.length; pos++) await t.prepare('UPDATE workspace_tags SET position=? WHERE id=?').run(pos, list[pos]);
      }
    });
    return { tags: await tagsOf(ws) };
  });

  /* ---------- projects ---------- */
  r('GET', '/api/projects', async (c) => {
    const today = todayOf(c.query);
    const u = c.user;
    let where = '1=1', params = [];
    if (u.role === 'pm') { where = 'p.pm_id=?'; params = [u.id]; }
    else if (u.role === 'stakeholder') { where = 'p.workspace_id=?'; params = [u.workspace_id]; }
    else if (u.role === 'member') { where = 'p.id IN (SELECT project_id FROM project_members WHERE user_id=?)'; params = [u.id]; }
    else if (c.query.workspace_id) { where = 'p.workspace_id=?'; params = [intId(c.query.workspace_id)]; }
    const rows = await db.prepare(
      `SELECT p.*, pm.name AS pm_name, w.name AS workspace_name,
              (SELECT COUNT(*) FROM project_members m WHERE m.project_id=p.id) AS member_count,
              (SELECT COUNT(*) FROM entries e WHERE e.project_id=p.id AND e.status='pending') AS pending_count,
              (SELECT COUNT(*) FROM entries e WHERE e.project_id=p.id AND e.user_id=? AND e.status='rejected') AS my_rejected,
              (SELECT COUNT(*) FROM deadlines d WHERE d.project_id=p.id AND d.done=0 AND d.date<?) AS overdue,
              (SELECT d.date FROM deadlines d WHERE d.project_id=p.id AND d.done=0 AND d.date>=? ORDER BY d.date LIMIT 1) AS next_deadline_date,
              (SELECT d.title FROM deadlines d WHERE d.project_id=p.id AND d.done=0 AND d.date>=? ORDER BY d.date LIMIT 1) AS next_deadline_title,
              (SELECT COUNT(*) FROM entries e WHERE e.project_id=p.id AND e.status='approved' AND e.date>? AND e.date<=?) AS updates_7d,
              (SELECT MAX(e.date) FROM entries e WHERE e.project_id=p.id AND e.status='approved') AS last_update
         FROM projects p JOIN users pm ON pm.id=p.pm_id JOIN workspaces w ON w.id=p.workspace_id
        WHERE ${where} ORDER BY p.archived, p.name COLLATE NOCASE`
    ).all(u.id, today, today, today, dayShift(today, -7), today, ...params);
    const mgr = u.role === 'admin' || u.role === 'pm';
    return {
      projects: rows.map((p) => ({
        id: p.id, name: p.name, description: p.description, workspace_id: p.workspace_id, workspace_name: p.workspace_name,
        pm_name: p.pm_name, archived: !!p.archived, member_count: p.member_count, overdue: p.overdue,
        next_deadline: p.next_deadline_date ? { date: p.next_deadline_date, title: p.next_deadline_title } : null,
        updates_7d: p.updates_7d, last_update: p.last_update,
        pending_count: mgr ? p.pending_count : undefined,
        my_rejected: u.role === 'member' ? p.my_rejected : undefined,
      })),
    };
  });
  r('POST', '/api/projects', { roles: ['admin', 'pm'] }, async (c) => {
    const name = str(c.body.name, { field: 'Project name', min: 1, max: 100 });
    const description = str(c.body.description, { field: 'Description', max: 500 });
    let workspace_id, pm_id;
    if (c.user.role === 'pm') { workspace_id = c.user.workspace_id; pm_id = c.user.id; }
    else {
      workspace_id = intId(c.body.workspace_id); pm_id = intId(c.body.pm_id);
      const pm = await db.prepare("SELECT 1 FROM users WHERE id=? AND role='pm' AND active=1 AND workspace_id=?").get(pm_id, workspace_id);
      if (!pm) throw bad('Choose an active project manager from that workspace.');
    }
    const info = await db.prepare('INSERT INTO projects(workspace_id,name,description,pm_id,created_at) VALUES (?,?,?,?,?)')
      .run(workspace_id, name, description, pm_id, Date.now());
    return { id: Number(info.lastInsertRowid) };
  });
  r('GET', '/api/projects/:id', async (c) => {
    const p = await loadProject(intId(c.params.id));
    const mode = await projectMode(c.user, p);
    const out = { project: projectSummary(p), mode };
    if (mode === 'manager') {
      out.members = (await db.prepare(
        `SELECT u.id, u.name, u.email, u.active, u.must_change FROM project_members m JOIN users u ON u.id=m.user_id
          WHERE m.project_id=? ORDER BY u.name COLLATE NOCASE`).all(p.id)).map((u) => ({ ...u, active: !!u.active, must_change: !!u.must_change }));
      out.available = await db.prepare(
        `SELECT id, name, email FROM users WHERE workspace_id=? AND role='member' AND active=1
            AND id NOT IN (SELECT user_id FROM project_members WHERE project_id=?) ORDER BY name COLLATE NOCASE`).all(p.workspace_id, p.id);
      out.share_token = p.share_token;
    }
    return out;
  });
  r('PATCH', '/api/projects/:id', async (c) => {
    const p = await managedProject(c.user, c.params.id);
    const name = c.body.name === undefined ? p.name : str(c.body.name, { field: 'Project name', min: 1, max: 100 });
    const description = c.body.description === undefined ? p.description : str(c.body.description, { field: 'Description', max: 500 });
    const archived = c.body.archived === undefined ? p.archived : (c.body.archived ? 1 : 0);
    // An archived project's public link stops working; unarchiving does not bring it back by itself.
    await db.prepare('UPDATE projects SET name=?, description=?, archived=?, share_token=CASE WHEN ?=1 THEN NULL ELSE share_token END WHERE id=?')
      .run(name, description, archived, archived, p.id);
    return { ok: true };
  });
  r('POST', '/api/projects/:id/members', async (c) => {
    const p = await managedProject(c.user, c.params.id);
    const uid = intId(c.body.user_id);
    const u = await db.prepare("SELECT * FROM users WHERE id=? AND role='member' AND active=1 AND workspace_id=?").get(uid, p.workspace_id);
    if (!u) throw bad('That person is not an active team member in this workspace.');
    await db.prepare('INSERT OR IGNORE INTO project_members(project_id,user_id,added_at) VALUES (?,?,?)').run(p.id, uid, Date.now());
    return { ok: true };
  });
  r('POST', '/api/projects/:id/new-member', async (c) => {
    const p = await managedProject(c.user, c.params.id);
    return db.tx(async (t) => {
      const u = await createUser(t, { workspace_id: p.workspace_id, name: c.body.name, email: c.body.email, role: 'member', created_by: c.user.id });
      await t.prepare('INSERT INTO project_members(project_id,user_id,added_at) VALUES (?,?,?)').run(p.id, u.id, Date.now());
      return { user_id: u.id, temp_password: u.temp };
    });
  });
  r('DELETE', '/api/projects/:id/members/:uid', async (c) => {
    const p = await managedProject(c.user, c.params.id);
    await db.prepare('DELETE FROM project_members WHERE project_id=? AND user_id=?').run(p.id, intId(c.params.uid));
    return { ok: true };
  });
  r('POST', '/api/projects/:id/share', async (c) => {
    const p = await managedProject(c.user, c.params.id);
    const action = c.body.action;
    if (p.archived) throw bad('Archived projects cannot have a public link.');
    let token = p.share_token;
    if (action === 'enable') { if (!token) token = crypto.randomBytes(24).toString('base64url'); }
    else if (action === 'rotate') token = crypto.randomBytes(24).toString('base64url');
    else if (action === 'disable') token = null;
    else throw bad('Unknown action.');
    await db.prepare('UPDATE projects SET share_token=? WHERE id=?').run(token, p.id);
    return { share_token: token };
  });

  /* ---------- calendar, entries, review ---------- */
  r('GET', '/api/projects/:id/calendar', async (c) => {
    const p = await loadProject(intId(c.params.id));
    const mode = await projectMode(c.user, p);
    const { from, to } = rangeOf(c.query);
    return buildCalendar(p, mode, c.user.id, from, to, { today: todayOf(c.query), tzo: tzOf(c.query) });
  });
  // A PDF of the team record, for the whole team or one person. Project managers only: it includes leave reasons and remarks.
  r('GET', '/api/projects/:id/report', async (c) => {
    const p = await managedProject(c.user, c.params.id);
    const from = needDate(c.query.from, 'From'), to = needDate(c.query.to, 'To');
    if (from > to || dayShift(from, 366) < to) throw bad('Pick a period of up to a year.');
    const memberId = c.query.member ? intId(c.query.member) : 0;
    const today = todayOf(c.query);
    const data = await buildCalendar(p, 'manager', c.user.id, from, to, { today, tzo: tzOf(c.query) });
    if (memberId && !data.members.some((m) => m.id === memberId)) throw notFound('That person is not on this project.');
    const who = memberId ? data.members.find((m) => m.id === memberId).name : 'team';
    const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'report';
    return { __file: {
      type: 'application/pdf',
      name: `${slug(p.name)}-${slug(who)}-${from}-to-${to}.pdf`,
      data: buildReport({ data, from, to, memberId, generatedBy: c.user.name, today }),
    } };
  });
  r('GET', '/api/share/:token/calendar', { public: true }, async (c) => {
    const row = await db.prepare('SELECT id FROM projects WHERE share_token=? AND archived=0').get(c.params.token);
    if (!row) throw notFound('This link is no longer active.');
    const { from, to } = rangeOf(c.query);
    return buildCalendar(await loadProject(row.id), 'public', 0, from, to);
  });

  function parseEntry(body, allowedSlugs) {
    const summary = str(body.summary, { field: 'Summary', max: 80 });
    const description = str(body.description, { field: 'Details', max: 4000 });
    const tags = [...new Set(Array.isArray(body.tags) ? body.tags : [])];
    if (!tags.every((t) => typeof t === 'string' && allowedSlugs.has(t))) throw bad('That tag is not available in this workspace.');
    if (!tags.length) throw bad('Pick at least one day tag.');
    if (description && !summary) throw bad('Add a one-line summary so this day shows on the calendar.');
    return { summary, description, tags };
  }
  r('PUT', '/api/projects/:id/entries/:date', { roles: ['member'] }, async (c) => {
    const p = await loadProject(intId(c.params.id));
    if (await projectMode(c.user, p) !== 'member') throw forbidden();
    if (p.archived) throw bad('This project is archived.');
    const date = needDate(c.params.date);
    const today = todayOf(c.query);
    if (date < dayShift(today, -400) || date > dayShift(today, 400)) throw bad('That date is too far from today.');
    const allowed = new Set((await tagsOf(p.workspace_id)).filter((t) => t.active).map((t) => t.slug));
    const e = parseEntry(c.body, allowed);
    await db.prepare(
      `INSERT INTO entries(project_id,user_id,date,summary,description,tags,status,submitted_at,first_submitted_at) VALUES (?,?,?,?,?,?, 'pending', ?, ?)
       ON CONFLICT(project_id,user_id,date) DO UPDATE SET summary=excluded.summary, description=excluded.description,
         tags=excluded.tags, status='pending', submitted_at=excluded.submitted_at`
    ).run(p.id, c.user.id, date, e.summary, e.description, JSON.stringify(e.tags), Date.now(), Date.now());
    return { ok: true, status: 'pending' };
  });
  r('DELETE', '/api/projects/:id/entries/:date', { roles: ['member'] }, async (c) => {
    const p = await loadProject(intId(c.params.id));
    if (await projectMode(c.user, p) !== 'member') throw forbidden();
    const date = needDate(c.params.date);
    const e = await db.prepare('SELECT * FROM entries WHERE project_id=? AND user_id=? AND date=?').get(p.id, c.user.id, date);
    if (!e) throw notFound('No entry for that day.');
    if (e.status === 'approved') throw bad('Approved entries cannot be deleted. Edit it to send a correction for approval.');
    await db.prepare('DELETE FROM entries WHERE id=?').run(e.id);
    return { ok: true };
  });

  /* ---------- time off: leave and holidays, marked by the team member (not day tags) ---------- */
  const TIME_OFF_KINDS = ['leave', 'holiday'];
  const datesBetween = (from, to) => { const out = []; for (let d = from; d <= to; d = dayShift(d, 1)) out.push(d); return out; };
  const isWeekend = (d) => { const w = new Date(d + 'T00:00:00Z').getUTCDay(); return w === 0 || w === 6; };
  function timeOffSpan(from, to, today) {
    needDate(from, 'From');
    to = to ? needDate(to, 'To') : from;
    if (from > to) throw bad('The end date is before the start date.');
    if (from < dayShift(today, -400) || to > dayShift(today, 400)) throw bad('That date is too far from today.');
    if (dayShift(from, 62) < to) throw bad('Pick at most about two months at a time.');
    return { from, to };
  }
  r('PUT', '/api/time-off', { roles: ['member'] }, async (c) => {
    const kind = c.body.kind;
    if (!TIME_OFF_KINDS.includes(kind)) throw bad('Choose leave or holiday.');
    const { from, to } = timeOffSpan(c.body.from, c.body.to, todayOf(c.query));
    const note = str(c.body.note, { field: 'Note', max: 200 });
    // A range skips Saturdays and Sundays, since they are not working days anyway. A single day is taken as asked.
    const days = from === to ? [from] : datesBetween(from, to).filter((d) => !isWeekend(d));
    if (!days.length) throw bad('That range has no weekdays.');
    await db.tx(async (t) => {
      for (const d of days) {
        await t.prepare(
          `INSERT INTO time_off(user_id,date,kind,note,created_at) VALUES (?,?,?,?,?)
           ON CONFLICT(user_id,date) DO UPDATE SET kind=excluded.kind, note=excluded.note`
        ).run(c.user.id, d, kind, note, Date.now());
      }
    });
    return { ok: true, days: days.length };
  });
  // Removes one day, or every marked day from :date up to ?to=
  r('DELETE', '/api/time-off/:date', { roles: ['member'] }, async (c) => {
    const today = todayOf(c.query);
    const { from, to } = timeOffSpan(c.params.date, c.query.to, today);
    // Leave that has already happened is part of the record. You can still cancel today's and future days.
    if (from < today) throw bad('Days that have already passed stay on your record, so they cannot be cleared.');
    const res = await db.prepare('DELETE FROM time_off WHERE user_id=? AND date BETWEEN ? AND ?').run(c.user.id, from, to);
    if (!res.changes) throw notFound('Nothing was marked on that day.');
    return { ok: true, days: res.changes };
  });

  r('GET', '/api/projects/:id/review', async (c) => {
    const p = await managedProject(c.user, c.params.id);
    const rows = await db.prepare(
      `SELECT e.*, u.name AS member_name FROM entries e JOIN users u ON u.id=e.user_id
        WHERE e.project_id=? AND e.status='pending' ORDER BY e.submitted_at`).all(p.id);
    const revs = await db.prepare(
      `SELECT rv.entry_id, rv.action, rv.remark, rv.created_at, u.name AS reviewer FROM reviews rv JOIN users u ON u.id=rv.reviewer_id
        WHERE rv.entry_id IN (SELECT id FROM entries WHERE project_id=? AND status='pending') ORDER BY rv.id`).all(p.id);
    return {
      tags: await tagsOf(p.workspace_id),
      entries: rows.map((e) => ({
        ...entryOut(e, revs.filter((x) => x.entry_id === e.id).map(({ entry_id, ...x }) => x), true), member_name: e.member_name,
      })),
    };
  });
  r('POST', '/api/entries/:id/review', async (c) => {
    const e = await db.prepare('SELECT * FROM entries WHERE id=?').get(intId(c.params.id));
    if (!e) throw notFound('Entry not found.');
    const p = await loadProject(e.project_id);
    if (await projectMode(c.user, p) !== 'manager') throw notFound('Entry not found.');
    const action = c.body.action;
    const remark = str(c.body.remark, { field: 'Remark', max: 1000 });
    if (!['approve', 'reject', 'remark'].includes(action)) throw bad('Unknown action.');
    if (action === 'reject' && !remark) throw bad('Add a remark so the team member knows what to change.');
    if (action === 'remark' && !remark) throw bad('Write a remark first.');
    await db.tx(async (t) => {
      if (action === 'approve') await t.prepare("UPDATE entries SET status='approved' WHERE id=?").run(e.id);
      if (action === 'reject') await t.prepare("UPDATE entries SET status='rejected' WHERE id=?").run(e.id);
      await t.prepare('INSERT INTO reviews(entry_id,reviewer_id,action,remark,created_at) VALUES (?,?,?,?,?)').run(e.id, c.user.id, action, remark, Date.now());
    });
    return { ok: true };
  });

  /* ---------- deadlines ---------- */
  r('POST', '/api/projects/:id/deadlines', async (c) => {
    const p = await managedProject(c.user, c.params.id);
    if (p.archived) throw bad('This project is archived.');
    const date = needDate(c.body.date);
    const title = str(c.body.title, { field: 'Title', min: 1, max: 80 });
    const note = str(c.body.note, { field: 'Note', max: 300 });
    await db.prepare('INSERT INTO deadlines(project_id,date,title,note,done,created_by,created_at) VALUES (?,?,?,?,0,?,?)')
      .run(p.id, date, title, note, c.user.id, Date.now());
    return { ok: true };
  });
  async function managedDeadline(user, idParam) {
    const d = await db.prepare('SELECT * FROM deadlines WHERE id=?').get(intId(idParam));
    if (!d) throw notFound('Deadline not found.');
    if (await projectMode(user, await loadProject(d.project_id)) !== 'manager') throw notFound('Deadline not found.');
    return d;
  }
  r('PATCH', '/api/deadlines/:id', async (c) => {
    const d = await managedDeadline(c.user, c.params.id);
    const date = c.body.date === undefined ? d.date : needDate(c.body.date);
    const title = c.body.title === undefined ? d.title : str(c.body.title, { field: 'Title', min: 1, max: 80 });
    const note = c.body.note === undefined ? d.note : str(c.body.note, { field: 'Note', max: 300 });
    const done = c.body.done === undefined ? d.done : (c.body.done ? 1 : 0);
    await db.prepare('UPDATE deadlines SET date=?, title=?, note=?, done=? WHERE id=?').run(date, title, note, done, d.id);
    return { ok: true };
  });
  r('DELETE', '/api/deadlines/:id', async (c) => {
    const d = await managedDeadline(c.user, c.params.id);
    await db.prepare('DELETE FROM deadlines WHERE id=?').run(d.id);
    return { ok: true };
  });

  /* ---------- dispatcher ---------- */
  async function handle(ctx) {
    const { method, pathname } = ctx;
    let matched = null;
    for (const rt of routes) {
      if (rt.method !== method) continue;
      const m = rt.re.exec(pathname);
      if (m) {
        ctx.params = {};
        rt.keys.forEach((k, i) => { try { ctx.params[k] = decodeURIComponent(m[i + 1]); } catch (e) { throw notFound(); } });
        matched = rt;
        break;
      }
    }
    if (!matched) {
      if (routes.some((rt) => rt.re.test(pathname))) throw new HttpError(405, 'Method not allowed.');
      throw notFound('Unknown API route.');
    }
    ctx.user = await A.userFromToken(db, ctx.token);
    if (!matched.opts.public) {
      if (!ctx.user) throw new HttpError(401, 'Please sign in.');
      if (ctx.user.must_change && pathname !== '/api/me' && pathname !== '/api/password') {
        throw new HttpError(403, 'Set a new password before continuing.');
      }
      if (matched.opts.roles && !matched.opts.roles.includes(ctx.user.role)) throw forbidden();
    }
    return matched.fn(ctx);
  }

  return { handle, HttpError };
}

module.exports = { createApi, HttpError };
