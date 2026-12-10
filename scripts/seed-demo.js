'use strict';
// Fills a database with a small demo organisation so you can click around every role.
// Usage: npm run seed            (uses data/app.db, or DATABASE_URL / DB_FILE)
// Every demo account gets the same password, printed at the end. Do not run this against real data.
const { open, seedDefaultTags, defaultTarget } = require('../lib/db');
const A = require('../lib/auth');

const PASSWORD = 'demo-pass-123';

async function main() {
const db = await open(defaultTarget());
const hash = A.hashPassword(PASSWORD);
const now = Date.now();
const id = async (stmt) => Number((await stmt).lastInsertRowid);

if (await db.prepare('SELECT 1 FROM workspaces').get()) { console.log('This database already has workspaces. Refusing to add demo data.'); process.exit(1); }
if (!await db.prepare("SELECT 1 FROM users WHERE role='admin'").get()) {
  await db.prepare("INSERT INTO users(workspace_id,email,name,role,pw_hash,must_change,active,created_at) VALUES (NULL,'admin@pmtool.local','Administrator','admin',?,0,1,?)").run(hash, now);
}
const user = (ws, email, name, role, by) => id(db.prepare('INSERT INTO users(workspace_id,email,name,role,pw_hash,must_change,active,created_by,created_at) VALUES (?,?,?,?,?,0,1,?,?)').run(ws, email, name, role, hash, by || null, now));
const ws = await id(db.prepare("INSERT INTO workspaces(name,created_at) VALUES ('Acme Corp',?)").run(now));
await seedDefaultTags(db, ws);
const pm = await user(ws, 'priya@acme.test', 'Priya (PM)', 'pm');
await user(ws, 'sam@acme.test', 'Sam (stakeholder)', 'stakeholder');
const jarir = await user(ws, 'jarir@acme.test', 'Jarir', 'member', pm);
const fayiz = await user(ws, 'fayiz@acme.test', 'Fayiz', 'member', pm);
const project = await id(db.prepare("INSERT INTO projects(workspace_id,name,description,pm_id,created_at) VALUES (?,?,?,?,?)").run(ws, 'Website relaunch', 'New marketing site and CMS migration', pm, now));
const pm2 = await id(db.prepare("INSERT INTO projects(workspace_id,name,description,pm_id,created_at) VALUES (?,?,?,?,?)").run(ws, 'Mobile app', 'Customer app v2', pm, now));
// The team record starts the day someone joins, so the demo team joined two weeks ago and has some history.
const joined = now - 14 * 864e5;
for (const u of [jarir, fayiz]) await db.prepare('INSERT INTO project_members(project_id,user_id,added_at) VALUES (?,?,?)').run(project, u, joined);
await db.prepare('INSERT INTO project_members(project_id,user_id,added_at) VALUES (?,?,?)').run(pm2, jarir, now);

const d = (offset) => { const x = new Date(); x.setDate(x.getDate() + offset); return x.toISOString().slice(0, 10); };
const entry = async (uid, offset, summary, description, tags, status, remark, lateDays = 0) => {
  // logged at 5 pm on the day (or a day or more later, to show the "logged late" mark); today's are logged just now
  const at = offset >= 0 ? now : Date.parse(d(offset) + 'T17:00:00Z') + lateDays * 864e5;
  const eid = Number((await db.prepare('INSERT INTO entries(project_id,user_id,date,summary,description,tags,status,submitted_at,first_submitted_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(project, uid, d(offset), summary, description, JSON.stringify(tags), status, at, at)).lastInsertRowid);
  if (status !== 'pending') await db.prepare('INSERT INTO reviews(entry_id,reviewer_id,action,remark,created_at) VALUES (?,?,?,?,?)').run(eid, pm, status === 'approved' ? 'approve' : 'reject', remark || '', now);
};
// two weeks of history: Jarir is dependable, Fayiz misses a couple of days and logs one late
const weekday = (off) => { const w = new Date(d(off) + 'T00:00:00Z').getUTCDay(); return w !== 0 && w !== 6; };
const jarirTasks = ['Set up the project skeleton', 'Wired up routing', 'Header and footer components', 'Responsive nav', 'Contact form', 'Form validation', 'Accessibility pass', 'Image optimisation'];
const fayizTasks = ['CMS content model', 'Imported blog posts', 'Redirect map', 'SEO metadata', 'Search indexing', 'Sitemap and robots'];
let ji = 0, fi = 0;
for (let off = -14; off <= -4; off++) {
  if (!weekday(off)) continue;
  if (off !== -10 && off !== -7) await entry(jarir, off, jarirTasks[ji++ % jarirTasks.length], 'Done and merged.', [['office'], ['wfh'], ['office'], ['site']][ji % 4], 'approved');
  if (off !== -9 && off !== -12 && off !== -6) await entry(fayiz, off, fayizTasks[fi++ % fayizTasks.length], 'Details in the ticket.', [['office'], ['office'], ['wfh']][fi % 3], 'approved', '', off === -5 ? 1 : 0);
}
await entry(jarir, -3, 'Built the login form', 'Validation and error states done. Waiting on API keys.', ['wfh'], 'approved', 'Good progress');
await entry(fayiz, -3, 'Payment API tests', 'Wrote 14 tests for the payments module.', ['office'], 'approved');
await entry(jarir, -2, 'Fixed 3 header bugs', 'Mobile menu, focus ring, logo scaling.', ['office'], 'approved');
await entry(fayiz, -2, 'Dentist in the morning', 'Back online by noon.', ['half'], 'approved');
await entry(jarir, -1, 'Started the dashboard page', 'Layout skeleton and chart placeholders.', ['office'], 'pending');
await entry(fayiz, -1, 'CMS import script', 'Imported 40 pages, 12 failed.', ['site'], 'rejected', 'Please list the 12 failed pages in the details.');
await entry(jarir, 0, 'Dashboard charts', 'Wired the first two charts.', ['office'], 'pending');
// Leave and holidays are marked separately from day tags.
const off = (uid, offset, kind, note) => db.prepare('INSERT INTO time_off(user_id,date,kind,note,created_at) VALUES (?,?,?,?,?)').run(uid, d(offset), kind, note, now);
await db.prepare('INSERT INTO time_off(user_id,date,kind,note,created_at) VALUES (?,?,?,?,?)').run(jarir, d(-10), 'holiday', 'Festival', Date.parse(d(-12) + 'T09:00:00Z'));
await db.prepare('INSERT INTO time_off(user_id,date,kind,note,created_at) VALUES (?,?,?,?,?)').run(fayiz, d(-9), 'leave', 'Medical appointment', Date.parse(d(-9) + 'T20:00:00Z')); // marked after the day: shows as late
await off(fayiz, 2, 'leave', 'Family event');
await off(fayiz, 3, 'leave', 'Family event');
await off(jarir, 6, 'holiday', '');
await db.prepare('INSERT INTO deadlines(project_id,date,title,note,done,created_by,created_at) VALUES (?,?,?,?,0,?,?)').run(project, d(4), 'Design review', 'Send the deck to the client by 5 pm', pm, now);
await db.prepare('INSERT INTO deadlines(project_id,date,title,note,done,created_by,created_at) VALUES (?,?,?,?,0,?,?)').run(project, d(12), 'Staging launch', '', pm, now);
await db.prepare('INSERT INTO deadlines(project_id,date,title,note,done,created_by,created_at) VALUES (?,?,?,?,1,?,?)').run(project, d(-5), 'Kick-off', '', pm, now);

console.log('Demo data created. Every account uses the password: ' + PASSWORD);
console.log('  admin@pmtool.local   Administrator');
console.log('  priya@acme.test      Project manager');
console.log('  sam@acme.test        Stakeholder');
console.log('  jarir@acme.test      Team member');
console.log('  fayiz@acme.test      Team member');
db.close();
}

main().catch((e) => { console.error(e.message); process.exit(1); });
