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
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString('utf8');
    let json = null; try { json = JSON.parse(text); } catch (e) { /* not json */ }
    return { status: res.status, body: json, text, res, buf };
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
  assert.equal((await S.fayiz.put(`/api/projects/${S.project}/entries/2026-12-10`, { summary: '', description: '', tags: ['sick'] })).status, 200);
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
  // back in service for the tests that follow
  await again.post('/api/password', { current: reset.body.temp_password, next: 'jarir-password-2' });
  S.jarir = again;
});

test('the administrator chooses the day tags for each workspace', async () => {
  const t1 = `/api/workspaces/${S.ws}/tags`;
  assert.equal((await S.pm.get(t1)).status, 403);
  assert.equal((await S.pm.post(t1, { label: 'Hack', color: 'red' })).status, 403);
  assert.equal((await S.fayiz.patch(`${t1}/sick`, { active: false })).status, 403);

  const first = await S.admin.get(t1);
  assert.equal(first.body.tags.length, 5, 'new workspaces start with the default tags');
  assert.equal((await S.admin.get(`/api/workspaces/${S.ws2}/tags`)).body.tags.length, 5);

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
  const up = await S.admin.patch(`${t1}/sick`, { move: 'up' });
  const order = up.body.tags.map((t) => t.slug);
  assert.ok(order.indexOf('sick') < order.indexOf('half'));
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
  assert.ok(Array.isArray(pub.body.tags) && pub.body.tags.length >= 5);
  await S.pm.post(`/api/projects/${S.project}/share`, { action: 'disable' });
});

test('team members mark leave and holidays separately from day tags', async () => {
  const q = '?today=2026-12-10', put = (c, body) => c.put('/api/time-off' + q, body);
  assert.equal((await put(S.pm, { kind: 'leave', from: '2026-12-14' })).status, 403, 'only team members mark time off');
  assert.equal((await put(S.st, { kind: 'leave', from: '2026-12-14' })).status, 403);
  assert.equal((await put(S.jarir, { kind: 'sick', from: '2026-12-14' })).status, 400, 'only leave or holiday');
  assert.equal((await put(S.jarir, { kind: 'leave', from: '2026-13-40' })).status, 400);
  assert.equal((await put(S.jarir, { kind: 'leave', from: '2026-12-15', to: '2026-12-14' })).status, 400);
  assert.equal((await put(S.jarir, { kind: 'leave', from: '2030-01-01' })).status, 400, 'too far from today');
  assert.equal((await put(S.jarir, { kind: 'leave', from: '2026-12-14', to: '2027-03-30' })).status, 400, 'range too long');
  assert.equal((await put(S.jarir, { kind: 'leave', from: '2026-12-19', to: '2026-12-20' })).status, 400, 'a weekend-only range has nothing to mark');

  const entriesBefore = (await S.pm.get(`/api/projects/${S.project}/calendar${range}`)).body.entries.length;
  const one = await put(S.jarir, { kind: 'holiday', from: '2026-12-12', note: 'Family event' });
  assert.equal(one.status, 200); assert.equal(one.body.days, 1, 'a single day is marked as asked, even on a weekend');
  const many = await put(S.fayiz, { kind: 'leave', from: '2026-12-14', to: '2026-12-20', note: 'Wedding' });
  assert.equal(many.body.days, 5, 'a range skips Saturday and Sunday');

  const cal = (c) => c.get(`/api/projects/${S.project}/calendar${range}`);
  const pm = (await cal(S.pm)).body;
  assert.equal(pm.time_off.length, 6);
  assert.equal(pm.time_off.find((t) => t.date === '2026-12-12').note, 'Family event', 'the project manager sees the reason');
  assert.equal(pm.entries.length, entriesBefore, 'time off is not an entry and needs no approval');
  const jar = (await cal(S.jarir)).body.time_off;
  assert.equal(jar.find((t) => t.date === '2026-12-12').note, 'Family event', 'you see your own reason');
  const theirs = jar.find((t) => t.date === '2026-12-14');
  assert.equal(theirs.kind, 'leave'); assert.equal(theirs.note, '', 'teammates see who is away, not why');
  const stOff = (await cal(S.st)).body.time_off;
  assert.equal(stOff.length, 6, 'stakeholders can see who was away');
  assert.ok(stOff.every((t) => t.note === ''), 'but never the reason');
  const link = (await S.pm.post(`/api/projects/${S.project}/share`, { action: 'enable' })).body.share_token;
  assert.deepEqual((await client().get(`/api/share/${link}/calendar${range}`)).body.time_off, []);
  await S.pm.post(`/api/projects/${S.project}/share`, { action: 'disable' });

  // marking the same day again replaces it
  await put(S.jarir, { kind: 'leave', from: '2026-12-12', note: '' });
  const again = (await cal(S.pm)).body.time_off.filter((t) => t.date === '2026-12-12');
  assert.equal(again.length, 1); assert.equal(again[0].kind, 'leave');

  // leave that has already happened is part of the record and cannot be cleared
  assert.equal((await S.fayiz.del('/api/time-off/2026-12-14?today=2026-12-20')).status, 400);
  // removing, for one day or a range, only ever touches your own
  assert.equal((await S.jarir.del('/api/time-off/2026-12-14' + q)).status, 404, 'cannot remove a teammate\'s days');
  assert.equal((await S.fayiz.del('/api/time-off/2026-12-14' + q + '&to=2026-12-16')).body.days, 3);
  assert.equal((await S.fayiz.del('/api/time-off/2026-12-14' + q + '&to=2026-12-16')).status, 404);
  assert.equal((await cal(S.pm)).body.time_off.length, 3, 'Jarir\'s day plus Fayiz\'s last two');
  assert.equal((await S.jarir.del('/api/time-off/2026-12-12' + q)).status, 200);
});

test('the team record: every working day gets a status and the totals stay on the record', async () => {
  const proj = (await S.pm.post('/api/projects', { name: 'Record check' })).body.id;
  const m = await S.pm.post(`/api/projects/${proj}/new-member`, { name: 'Zed', email: 'zed@acme.test' });
  const zed = client(); await zed.login('zed@acme.test', m.body.temp_password);
  await zed.post('/api/password', { current: m.body.temp_password, next: 'zed-password-1' });
  await db.prepare('UPDATE project_members SET added_at=? WHERE project_id=?').run(Date.parse('2026-12-07T09:00:00Z'), proj);

  const q = '?today=2026-12-18';
  const log = (date) => zed.put(`/api/projects/${proj}/entries/${date}${q}`, { summary: 'Did ' + date, description: '', tags: ['office'] });
  for (const d of ['2026-12-07', '2026-12-08', '2026-12-11', '2026-12-14', '2026-12-15']) assert.equal((await log(d)).status, 200);
  assert.equal((await zed.put('/api/time-off' + q, { kind: 'leave', from: '2026-12-10' })).status, 200);
  assert.equal((await zed.put('/api/time-off' + q, { kind: 'holiday', from: '2026-12-16', note: 'Festival' })).status, 200);

  const range = '?from=2026-12-07&to=2026-12-18&today=2026-12-18&tzo=0';
  const entryId = async (date) => (await S.pm.get(`/api/projects/${proj}/calendar${range}`)).body.entries.find((e) => e.date === date).id;
  for (const d of ['2026-12-07', '2026-12-14', '2026-12-15']) assert.equal((await S.pm.post(`/api/entries/${await entryId(d)}/review`, { action: 'approve' })).status, 200);
  assert.equal((await S.pm.post(`/api/entries/${await entryId('2026-12-11')}/review`, { action: 'reject', remark: 'Add detail' })).status, 200);
  // when each was first logged: on the day, or after it had ended
  const first = (date, iso) => db.prepare('UPDATE entries SET first_submitted_at=? WHERE project_id=? AND date=?').run(Date.parse(iso), proj, date);
  for (const d of ['2026-12-07', '2026-12-08', '2026-12-11', '2026-12-14', '2026-12-15']) await first(d, d + 'T10:00:00Z');
  await first('2026-12-14', '2026-12-15T08:00:00Z');
  await db.prepare('UPDATE time_off SET created_at=? WHERE date=?').run(Date.parse('2026-12-17T08:00:00Z'), '2026-12-16');

  const view = async (c) => (await c.get(`/api/projects/${proj}/calendar${range}`)).body;
  const statuses = (b) => Object.fromEntries(b.marks.map((x) => [x.date.slice(8), x.status]));
  const pm = await view(S.pm);
  assert.deepEqual(statuses(pm), { '07': 'done', '08': 'review', '09': 'missed', '10': 'leave', '11': 'changes', '14': 'done', '15': 'done', '16': 'holiday', '17': 'missed', '18': 'open' },
    'weekends carry no mark; a working day with nothing logged is missed; today is open until it is over');
  assert.deepEqual(pm.marks.filter((x) => x.late).map((x) => x.date), ['2026-12-14', '2026-12-16'], 'late logging is flagged');
  assert.equal(pm.members.find((x) => x.name === 'Zed').since, '2026-12-07', 'the record starts the day they joined');
  const rec = pm.record[0];
  assert.deepEqual({ done: rec.done, review: rec.review, changes: rec.changes, missed: rec.missed, leave: rec.leave, holiday: rec.holiday, streak: rec.streak, best: rec.best, score: rec.score },
    { done: 3, review: 1, changes: 1, missed: 2, leave: 1, holiday: 1, streak: 0, best: 2, score: 57 });

  // stakeholders see the same record, but a returned day just reads as "in review"
  const st = await view(S.st);
  assert.equal(statuses(st)['11'], 'review');
  assert.equal(st.record[0].changes, 0); assert.equal(st.record[0].review, 2); assert.equal(st.record[0].missed, 2);
  assert.equal(st.record[0].leave, 1);
  assert.equal(st.entries.every((e) => e.status === 'approved'), true, 'stakeholders still only read approved work');
  // the person themself sees the exact status of their own day
  assert.equal(statuses(await view(zed))['11'], 'changes');
  // public links show approved work only: no marks, no record
  const link = (await S.pm.post(`/api/projects/${proj}/share`, { action: 'enable' })).body.share_token;
  const pub = (await client().get(`/api/share/${link}/calendar${range}`)).body;
  assert.deepEqual([pub.marks, pub.record, pub.time_off], [[], [], []]);

  // past leave is permanent, today's and future leave can be cancelled
  assert.equal((await zed.del('/api/time-off/2026-12-10' + q)).status, 400);
  await zed.put('/api/time-off' + q, { kind: 'leave', from: '2026-12-21' });
  assert.equal((await zed.del('/api/time-off/2026-12-21' + q)).status, 200);
  // PDF reports: whole team and one person, project managers only
  {
    const rq = `?from=2026-12-07&to=2026-12-18&today=2026-12-18&tzo=0`;
    const zedId = (await S.pm.get(`/api/projects/${proj}/calendar${range}`)).body.members.find((x) => x.name === 'Zed').id;
    const team = await S.pm.get(`/api/projects/${proj}/report${rq}`);
    assert.equal(team.status, 200);
    assert.equal(team.res.headers.get('content-type'), 'application/pdf');
    assert.match(team.res.headers.get('content-disposition'), /^attachment; filename="record-check-team-2026-12-07-to-2026-12-18\.pdf"$/);
    assert.equal(team.buf.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.match(team.buf.subarray(-6).toString('latin1'), /%%EOF/);
    const one = await S.pm.get(`/api/projects/${proj}/report${rq}&member=${zedId}`);
    assert.equal(one.status, 200);
    assert.match(one.res.headers.get('content-disposition'), /record-check-zed-/);
    assert.equal((await S.pm.get(`/api/projects/${proj}/report${rq}&member=999999`)).status, 404);
    assert.equal((await S.pm.get(`/api/projects/${proj}/report?from=2026-01-01&to=2027-06-01&today=2026-12-18`)).status, 400);
    assert.equal((await S.pm.get(`/api/projects/${proj}/report?from=nope&to=2026-12-18`)).status, 400);
    assert.equal((await zed.get(`/api/projects/${proj}/report${rq}`)).status, 403, 'members cannot download reports');
    assert.equal((await S.st.get(`/api/projects/${proj}/report${rq}`)).status, 403, 'stakeholders cannot either');
    assert.equal((await client().get(`/api/projects/${proj}/report${rq}`)).status, 401);
    assert.equal((await S.pm2.get(`/api/projects/${proj}/report${rq}`)).status, 404, 'nor can another manager');
  }
  // days before someone joined are never held against them
  await db.prepare('UPDATE project_members SET added_at=? WHERE project_id=?').run(Date.parse('2026-12-16T09:00:00Z'), proj);
  await db.prepare('DELETE FROM entries WHERE project_id=? AND date < ?').run(proj, '2026-12-16');
  await db.prepare('DELETE FROM time_off WHERE date < ?').run('2026-12-16');
  assert.deepEqual(statuses(await view(S.pm)), { '16': 'holiday', '17': 'missed', '18': 'open' });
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
