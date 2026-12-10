'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../lib/db');
const { createServer, ensureAdmin } = require('../server');
const A = require('../lib/auth');

process.env.ADMIN_EMAIL = 'root@example.com';
process.env.ADMIN_PASSWORD = 'root-password-1';

let server, base, db;
test.before(async () => {
  db = await open(':memory:');
  await ensureAdmin(db);
  server = createServer(db, { limiter: A.makeLimiter(db, 5, 60000) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => server.close());

/** A tiny client that keeps its own session cookie. */
function client() {
  let cookie = '';
  async function call(method, path, body, extra = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...extra },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0].startsWith('sid=') && sc.split(';')[0] !== 'sid=' ? sc.split(';')[0] : '';
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (e) { /* not json */ }
    return { status: res.status, body: json, text, res };
  }
  return {
    get: (p) => call('GET', p), post: (p, b = {}) => call('POST', p, b), put: (p, b) => call('PUT', p, b),
    patch: (p, b) => call('PATCH', p, b), del: (p) => call('DELETE', p), raw: call,
    async login(email, password) { const r = await call('POST', '/api/login', { email, password }); assert.equal(r.status, 200, r.text); return r.body; },
  };
}

const S = {}; // shared state between the ordered tests below

test('admin signs in and creates a workspace plus PM and stakeholder accounts', async () => {
  S.admin = client();
  const me = await S.admin.login('root@example.com', 'root-password-1');
  assert.equal(me.role, 'admin');
  assert.equal(me.must_change, true, 'the bootstrap admin must pick their own password');
  assert.equal((await S.admin.get('/api/workspaces')).status, 403);
  assert.equal((await S.admin.post('/api/password', { current: 'root-password-1', next: 'admin-chosen-pass-1' })).status, 200);

  const ws = await S.admin.post('/api/workspaces', { name: 'Acme Corp' });
  assert.equal(ws.status, 200);
  S.ws = ws.body.id;
  assert.equal((await S.admin.post('/api/workspaces', { name: 'acme corp' })).status, 409);
  S.ws2 = (await S.admin.post('/api/workspaces', { name: 'Other Org' })).body.id;

  const pm = await S.admin.post('/api/users', { workspace_id: S.ws, name: 'Priya PM', email: 'priya@acme.test', role: 'pm' });
  assert.equal(pm.status, 200);
  assert.ok(pm.body.temp_password.length >= 10);
  S.pmTemp = pm.body.temp_password;
  const st = await S.admin.post('/api/users', { workspace_id: S.ws, name: 'Sam Stakeholder', email: 'sam@acme.test', role: 'stakeholder' });
  S.stTemp = st.body.temp_password;
  const pm2 = await S.admin.post('/api/users', { workspace_id: S.ws, name: 'Paul PM', email: 'paul@acme.test', role: 'pm' });
  S.pm2Temp = pm2.body.temp_password;
  const stOther = await S.admin.post('/api/users', { workspace_id: S.ws2, name: 'Olga Other', email: 'olga@other.test', role: 'stakeholder' });
  S.stOtherTemp = stOther.body.temp_password;

  assert.equal((await S.admin.post('/api/users', { workspace_id: S.ws, name: 'X', email: 'priya@acme.test', role: 'pm' })).status, 409);
  assert.equal((await S.admin.post('/api/users', { workspace_id: S.ws, name: 'X', email: 'x@acme.test', role: 'admin' })).status, 400);
});

test('first sign-in forces a password change', async () => {
  S.pm = client();
  await S.pm.login('priya@acme.test', S.pmTemp);
  assert.equal((await S.pm.get('/api/projects')).status, 403);
  assert.equal((await S.pm.post('/api/password', { current: 'wrong-wrong', next: 'a-new-password' })).status, 400);
  assert.equal((await S.pm.post('/api/password', { current: S.pmTemp, next: 'short' })).status, 400);
  assert.equal((await S.pm.post('/api/password', { current: S.pmTemp, next: 'priya-password-1' })).status, 200);
  assert.equal((await S.pm.get('/api/projects')).status, 200);

  for (const [key, email, temp, next] of [['st', 'sam@acme.test', S.stTemp, 'sam-password-1'], ['pm2', 'paul@acme.test', S.pm2Temp, 'paul-password-1'], ['stOther', 'olga@other.test', S.stOtherTemp, 'olga-password-1']]) {
    S[key] = client(); await S[key].login(email, temp);
    assert.equal((await S[key].post('/api/password', { current: temp, next })).status, 200);
  }
});

test('project manager creates a project and team member accounts', async () => {
  const p = await S.pm.post('/api/projects', { name: 'Website relaunch', description: 'New marketing site' });
  assert.equal(p.status, 200);
  S.project = p.body.id;
  const m1 = await S.pm.post(`/api/projects/${S.project}/new-member`, { name: 'Jarir', email: 'jarir@acme.test' });
  const m2 = await S.pm.post(`/api/projects/${S.project}/new-member`, { name: 'Fayiz', email: 'fayiz@acme.test' });
  assert.equal(m1.status, 200); assert.equal(m2.status, 200);
  S.jarir = client(); await S.jarir.login('jarir@acme.test', m1.body.temp_password);
  await S.jarir.post('/api/password', { current: m1.body.temp_password, next: 'jarir-password-1' });
  S.fayiz = client(); await S.fayiz.login('fayiz@acme.test', m2.body.temp_password);
  await S.fayiz.post('/api/password', { current: m2.body.temp_password, next: 'fayiz-password-1' });

  // roles and boundaries
  assert.equal((await S.jarir.post('/api/projects', { name: 'Nope' })).status, 403);
  assert.equal((await S.st.post('/api/projects', { name: 'Nope' })).status, 403);
  assert.equal((await S.pm.post('/api/users', { name: 'Hacker', email: 'h@acme.test', role: 'pm' })).status, 403);
  assert.equal((await S.pm2.get(`/api/projects/${S.project}`)).status, 404);
  assert.equal((await S.stOther.get(`/api/projects/${S.project}`)).status, 404);
  assert.equal((await S.pm2.post(`/api/projects/${S.project}/deadlines`, { date: '2026-12-20', title: 'x' })).status, 404);
});

const range = '?from=2026-11-30&to=2027-01-10';

test('entries stay hidden until the project manager approves them', async () => {
  const put = await S.jarir.put(`/api/projects/${S.project}/entries/2026-12-10`, { summary: 'Login screen', description: 'Built form + validation', tags: ['wfh'] });
  assert.equal(put.status, 200);
  assert.equal((await S.jarir.put(`/api/projects/${S.project}/entries/2026-12-10`, { summary: '', description: 'x', tags: [] })).status, 400);
  // a day tag is mandatory, with or without a summary
  const noTag = await S.jarir.put(`/api/projects/${S.project}/entries/2026-12-12`, { summary: 'Did things', description: '', tags: [] });
  assert.equal(noTag.status, 400);
  assert.match(noTag.body.error, /day tag/);
  assert.equal((await S.jarir.put(`/api/projects/${S.project}/entries/2026-12-12`, { summary: 'Did things' })).status, 400);
  assert.equal((await S.jarir.put(`/api/projects/${S.project}/entries/2026-12-12`, { summary: '', description: '', tags: [] })).status, 400);
  assert.equal((await S.jarir.put(`/api/projects/${S.project}/entries/2026-12-10`, { summary: 'x', tags: ['nonsense'] })).status, 400);
  assert.equal((await S.fayiz.put(`/api/projects/${S.project}/entries/2026-12-10`, { summary: '', description: '', tags: ['leave'] })).status, 200);
  assert.equal((await S.st.put(`/api/projects/${S.project}/entries/2026-12-10`, { summary: 'x' })).status, 403);

  const cal = (c) => c.get(`/api/projects/${S.project}/calendar${range}`);
  assert.equal((await cal(S.jarir)).body.entries.length, 1, 'author sees own pending entry only');
  assert.equal((await cal(S.fayiz)).body.entries.length, 1, 'fayiz sees only his own pending entry');
  assert.equal((await cal(S.st)).body.entries.length, 0, 'stakeholder sees nothing yet');
  assert.equal((await cal(S.pm)).body.entries.length, 2, 'PM sees everything');

  const q = await S.pm.get(`/api/projects/${S.project}/review`);
  assert.equal(q.body.entries.length, 2);
  const jarirEntry = q.body.entries.find((e) => e.member_name === 'Jarir');
  const fayizEntry = q.body.entries.find((e) => e.member_name === 'Fayiz');
  S.jarirEntry = jarirEntry.id;

  // approve with a remark
  assert.equal((await S.pm.post(`/api/entries/${jarirEntry.id}/review`, { action: 'approve', remark: 'Nice work' })).status, 200);
  // reject must carry a remark
  assert.equal((await S.pm.post(`/api/entries/${fayizEntry.id}/review`, { action: 'reject', remark: '' })).status, 400);
  assert.equal((await S.pm.post(`/api/entries/${fayizEntry.id}/review`, { action: 'reject', remark: 'Please add the leave dates' })).status, 200);
  // others cannot review
  assert.equal((await S.jarir.post(`/api/entries/${jarirEntry.id}/review`, { action: 'approve' })).status, 404);
  assert.equal((await S.pm2.post(`/api/entries/${jarirEntry.id}/review`, { action: 'approve' })).status, 404);
  assert.equal((await S.st.post(`/api/entries/${jarirEntry.id}/review`, { action: 'approve' })).status, 404);

  const st = (await cal(S.st)).body;
  assert.equal(st.entries.length, 1);
  assert.equal(st.entries[0].summary, 'Login screen');
  assert.equal(st.entries[0].reviews, undefined, 'stakeholders never see remarks');
  assert.equal(st.entries[0].description, 'Built form + validation');

  const fay = (await cal(S.fayiz)).body.entries;
  const own = fay.find((e) => e.user_id !== st.entries[0].user_id);
  assert.equal(own.status, 'rejected');
  assert.equal(own.reviews[0].remark, 'Please add the leave dates');
  assert.ok(fay.find((e) => e.summary === 'Login screen'), 'team members see approved entries of teammates');
  assert.equal(fay.find((e) => e.summary === 'Login screen').reviews, undefined, 'but not their remarks');
});

test('editing an approved entry sends it back for approval', async () => {
  await S.jarir.put(`/api/projects/${S.project}/entries/2026-12-10`, { summary: 'Login screen v2', description: 'x', tags: ['office'] });
  const cal = await S.st.get(`/api/projects/${S.project}/calendar${range}`);
  assert.equal(cal.body.entries.length, 0);
  assert.equal((await S.jarir.del(`/api/projects/${S.project}/entries/2026-12-10`)).status, 200);
  assert.equal((await S.jarir.del(`/api/projects/${S.project}/entries/2026-12-10`)).status, 404);
});

test('approved entries cannot be deleted by their author; managers can send them back', async () => {
  await S.jarir.put(`/api/projects/${S.project}/entries/2026-12-11`, { summary: 'API wiring', description: '', tags: ['office'] });
  const q = (await S.pm.get(`/api/projects/${S.project}/review`)).body.entries.find((e) => e.summary === 'API wiring');
  await S.pm.post(`/api/entries/${q.id}/review`, { action: 'approve', remark: '' });
  assert.equal((await S.jarir.del(`/api/projects/${S.project}/entries/2026-12-11`)).status, 400);
  assert.equal((await S.pm.post(`/api/entries/${q.id}/review`, { action: 'remark', remark: 'Add the ticket link next time' })).status, 200);
  assert.equal((await S.pm.post(`/api/entries/${q.id}/review`, { action: 'reject', remark: 'Wrong day' })).status, 200);
  assert.equal((await S.st.get(`/api/projects/${S.project}/calendar${range}`)).body.entries.length, 0);
});

test('deadlines are managed by the project manager and visible to everyone with access', async () => {
  const d = await S.pm.post(`/api/projects/${S.project}/deadlines`, { date: '2026-12-18', title: 'Design review', note: 'Send to client' });
  assert.equal(d.status, 200);
  assert.equal((await S.jarir.post(`/api/projects/${S.project}/deadlines`, { date: '2026-12-18', title: 'x' })).status, 403);
  assert.equal((await S.pm.post(`/api/projects/${S.project}/deadlines`, { date: '2026-13-40', title: 'x' })).status, 400);
  const cal = (await S.st.get(`/api/projects/${S.project}/calendar${range}`)).body;
  assert.equal(cal.deadlines.length, 1);
  const id = cal.deadlines[0].id;
  assert.equal((await S.pm.patch(`/api/deadlines/${id}`, { done: true })).status, 200);
  assert.equal((await S.jarir.patch(`/api/deadlines/${id}`, { done: false })).status, 404);
  assert.equal((await S.st.get(`/api/projects/${S.project}/calendar${range}`)).body.deadlines[0].done, true);
});

test('stakeholders see every project in their workspace and nothing else', async () => {
  const other = await S.pm2.post('/api/projects', { name: 'Mobile app', description: '' });
  const mine = await S.st.get('/api/projects');
  assert.deepEqual(mine.body.projects.map((p) => p.name).sort(), ['Mobile app', 'Website relaunch']);
  assert.equal((await S.st.get(`/api/projects/${other.body.id}`)).status, 200);
  assert.equal((await S.stOther.get('/api/projects')).body.projects.length, 0);
  assert.equal((await S.jarir.get('/api/projects')).body.projects.length, 1, 'members only see their projects');
  assert.equal((await S.pm.get('/api/projects')).body.projects.length, 1, 'PMs only see their own projects');
  assert.equal((await S.jarir.get(`/api/projects/${other.body.id}`)).status, 404);
});

test('public share link: enable, read-only view, rotate, disable', async () => {
  assert.equal((await S.jarir.post(`/api/projects/${S.project}/share`, { action: 'enable' })).status, 403);
  assert.equal((await S.st.post(`/api/projects/${S.project}/share`, { action: 'enable' })).status, 403);
  assert.equal((await S.pm2.post(`/api/projects/${S.project}/share`, { action: 'enable' })).status, 404);
  const on = await S.pm.post(`/api/projects/${S.project}/share`, { action: 'enable' });
  const token = on.body.share_token;
  assert.ok(token && token.length >= 30);
  assert.equal((await S.pm.post(`/api/projects/${S.project}/share`, { action: 'enable' })).body.share_token, token, 'enable is idempotent');

  const anon = client();
  // approve one entry so the public page has something to show
  await S.jarir.put(`/api/projects/${S.project}/entries/2026-12-14`, { summary: 'Public summary', description: 'Private detail', tags: ['site'] });
  const q = (await S.pm.get(`/api/projects/${S.project}/review`)).body.entries.find((e) => e.summary === 'Public summary');
  await S.pm.post(`/api/entries/${q.id}/review`, { action: 'approve', remark: 'internal remark' });

  const pub = await anon.get(`/api/share/${token}/calendar${range}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.entries.length, 1);
  assert.equal(pub.body.entries[0].description, undefined);
  assert.equal(pub.body.entries[0].reviews, undefined);
  assert.equal(pub.body.deadlines[0].note, '');
  assert.ok(!pub.text.includes('internal remark') && !pub.text.includes('Private detail') && !pub.text.includes('@acme.test'));
  assert.equal((await anon.get(`/api/projects/${S.project}/calendar${range}`)).status, 401);
  assert.equal((await anon.put(`/api/projects/${S.project}/entries/2026-12-14`, { summary: 'x' })).status, 401);

  const rot = await S.pm.post(`/api/projects/${S.project}/share`, { action: 'rotate' });
  assert.notEqual(rot.body.share_token, token);
  assert.equal((await anon.get(`/api/share/${token}/calendar${range}`)).status, 404, 'old link stops working');
  assert.equal((await anon.get(`/api/share/${rot.body.share_token}/calendar${range}`)).status, 200);
  await S.pm.post(`/api/projects/${S.project}/share`, { action: 'disable' });
  assert.equal((await anon.get(`/api/share/${rot.body.share_token}/calendar${range}`)).status, 404);
});

test('deactivating or resetting an account ends its sessions', async () => {
  const jarirId = (await S.pm.get(`/api/projects/${S.project}`)).body.members.find((m) => m.name === 'Jarir').id;
  assert.equal((await S.pm2.patch(`/api/users/${jarirId}`, { active: false })).status, 404);
  assert.equal((await S.pm.patch(`/api/users/${jarirId}`, { active: false })).status, 200);
  assert.equal((await S.jarir.get('/api/me')).status, 401);
  assert.equal((await client().raw('POST', '/api/login', { email: 'jarir@acme.test', password: 'jarir-password-1' })).status, 401);
  await S.pm.patch(`/api/users/${jarirId}`, { active: true });
  const reset = await S.pm.post(`/api/users/${jarirId}/reset-password`);
  assert.equal(reset.status, 200);
  const again = client();
  await again.login('jarir@acme.test', reset.body.temp_password);
  assert.equal((await again.get('/api/projects')).status, 403, 'must change password after a reset');
});

test('the administrator chooses the day tags for each workspace', async () => {
  const t1 = `/api/workspaces/${S.ws}/tags`;
  assert.equal((await S.pm.get(t1)).status, 403);
  assert.equal((await S.pm.post(t1, { label: 'Hack', color: 'red' })).status, 403);
  assert.equal((await S.fayiz.patch(`${t1}/leave`, { active: false })).status, 403);

  const first = await S.admin.get(t1);
  assert.equal(first.body.tags.length, 7, 'new workspaces start with the default tags');
  assert.equal((await S.admin.get(`/api/workspaces/${S.ws2}/tags`)).body.tags.length, 7);

  const add = await S.admin.post(t1, { label: 'Training', color: 'teal' });
  assert.equal(add.status, 200);
  assert.ok(add.body.tags.some((t) => t.slug === 'training' && t.color === 'teal' && t.active));
  assert.equal((await S.admin.post(t1, { label: 'training', color: 'teal' })).status, 409);
  assert.equal((await S.admin.post(t1, { label: 'Odd', color: 'chartreuse' })).status, 400);
  assert.equal((await S.admin.post(t1, { label: '', color: 'teal' })).status, 400);

  const cal = () => S.pm.get(`/api/projects/${S.project}/calendar${range}`);
  assert.ok((await cal()).body.tags.some((t) => t.slug === 'training'), 'calendar carries the workspace tags');

  // members can use the new tag, but not tags that only exist in another workspace
  assert.equal((await S.fayiz.put(`/api/projects/${S.project}/entries/2026-12-15`, { summary: 'Security course', tags: ['training'] })).status, 200);
  await S.admin.post(`/api/workspaces/${S.ws2}/tags`, { label: 'Remote', color: 'blue' });
  assert.equal((await S.fayiz.put(`/api/projects/${S.project}/entries/2026-12-16`, { summary: 'x', tags: ['remote'] })).status, 400);

  // rename and recolour keep the tag's identity
  const ren = await S.admin.patch(`${t1}/office`, { label: 'At the office', color: 'orange' });
  assert.deepEqual(ren.body.tags.find((t) => t.slug === 'office'), { slug: 'office', label: 'At the office', color: 'orange', active: true });
  assert.equal((await S.admin.patch(`${t1}/wfh`, { label: 'at the office' })).status, 409);

  // reorder
  const up = await S.admin.patch(`${t1}/leave`, { move: 'up' });
  const order = up.body.tags.map((t) => t.slug);
  assert.ok(order.indexOf('leave') < order.indexOf('half'));
  assert.equal((await S.admin.patch(`${t1}/nothing`, { move: 'up' })).status, 404);

  // hiding stops new use but keeps history
  const hide = await S.admin.patch(`${t1}/training`, { active: false });
  assert.equal(hide.body.tags.find((t) => t.slug === 'training').active, false);
  assert.equal((await S.fayiz.put(`/api/projects/${S.project}/entries/2026-12-17`, { summary: 'More training', tags: ['training'] })).status, 400);
  const past = (await cal()).body;
  assert.ok(past.entries.some((e) => e.tags.includes('training')), 'earlier entries keep their hidden tag');
  assert.equal((await S.admin.patch(`${t1}/training`, { active: true })).body.tags.find((t) => t.slug === 'training').active, true);

  // there must always be at least one active tag, because picking one is mandatory
  const active = (await S.admin.get(t1)).body.tags.filter((t) => t.active).map((t) => t.slug);
  let last;
  for (const slug of active) last = await S.admin.patch(`${t1}/${slug}`, { active: false });
  assert.equal(last.status, 400);
  assert.match(last.body.error, /at least one active tag/);
  for (const slug of active.slice(0, -1)) await S.admin.patch(`${t1}/${slug}`, { active: true });

  // public links carry tag names and colours too
  const link = (await S.pm.post(`/api/projects/${S.project}/share`, { action: 'enable' })).body.share_token;
  const pub = await client().get(`/api/share/${link}/calendar${range}`);
  assert.ok(Array.isArray(pub.body.tags) && pub.body.tags.length >= 7);
  await S.pm.post(`/api/projects/${S.project}/share`, { action: 'disable' });
});

test('request hardening', async () => {
  const c = client();
  // wrong origin
  const evil = await c.raw('POST', '/api/login', { email: 'a@b.co', password: 'x' }, { Origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  // form post rather than JSON
  const form = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=a&password=b' });
  assert.equal(form.status, 415);
  // path traversal on static files
  const trav = await fetch(base + '/..%2f..%2fpackage.json');
  assert.equal(trav.status, 404);
  // security headers
  const home = await fetch(base + '/');
  assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(home.headers.get('referrer-policy'), 'no-referrer');
  assert.equal((await fetch(base + '/healthz')).status, 200);
  // login throttling
  let last;
  for (let i = 0; i < 6; i++) last = await c.raw('POST', '/api/login', { email: 'priya@acme.test', password: 'wrong-' + i });
  assert.equal(last.status, 429);
});
