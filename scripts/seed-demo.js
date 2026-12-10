'use strict';
// Fills a database with a small demo organisation so you can click around every role.
// Usage: npm run seed            (uses data/app.db, or DB_FILE)
// Every demo account gets the same password, printed at the end. Do not run this against real data.
const path = require('path');
const { open, seedDefaultTags } = require('../lib/db');
const A = require('../lib/auth');

const file = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'app.db');
const db = open(file);
const PASSWORD = 'demo-pass-123';
const hash = A.hashPassword(PASSWORD);
const now = Date.now();

if (db.prepare('SELECT 1 FROM workspaces').get()) { console.log('This database already has workspaces. Refusing to add demo data.'); process.exit(1); }
if (!db.prepare("SELECT 1 FROM users WHERE role='admin'").get()) {
  db.prepare("INSERT INTO users(workspace_id,email,name,role,pw_hash,must_change,active,created_at) VALUES (NULL,'admin@pmtool.local','Administrator','admin',?,0,1,?)").run(hash, now);
}
const user = (ws, email, name, role, by) => Number(db.prepare('INSERT INTO users(workspace_id,email,name,role,pw_hash,must_change,active,created_by,created_at) VALUES (?,?,?,?,?,0,1,?,?)').run(ws, email, name, role, hash, by || null, now).lastInsertRowid);
const ws = Number(db.prepare("INSERT INTO workspaces(name,created_at) VALUES ('Acme Corp',?)").run(now).lastInsertRowid);
seedDefaultTags(db, ws);
const pm = user(ws, 'priya@acme.test', 'Priya (PM)', 'pm');
user(ws, 'sam@acme.test', 'Sam (stakeholder)', 'stakeholder');
const jarir = user(ws, 'jarir@acme.test', 'Jarir', 'member', pm);
const fayiz = user(ws, 'fayiz@acme.test', 'Fayiz', 'member', pm);
const project = Number(db.prepare("INSERT INTO projects(workspace_id,name,description,pm_id,created_at) VALUES (?,?,?,?,?)").run(ws, 'Website relaunch', 'New marketing site and CMS migration', pm, now).lastInsertRowid);
const pm2 = db.prepare("INSERT INTO projects(workspace_id,name,description,pm_id,created_at) VALUES (?,?,?,?,?)").run(ws, 'Mobile app', 'Customer app v2', pm, now).lastInsertRowid;
[jarir, fayiz].forEach((u) => db.prepare('INSERT INTO project_members VALUES (?,?)').run(project, u));
db.prepare('INSERT INTO project_members VALUES (?,?)').run(pm2, jarir);

const d = (offset) => { const x = new Date(); x.setDate(x.getDate() + offset); return x.toISOString().slice(0, 10); };
const entry = (uid, offset, summary, description, tags, status, remark) => {
  const id = Number(db.prepare('INSERT INTO entries(project_id,user_id,date,summary,description,tags,status,submitted_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(project, uid, d(offset), summary, description, JSON.stringify(tags), status, now).lastInsertRowid);
  if (status !== 'pending') db.prepare('INSERT INTO reviews(entry_id,reviewer_id,action,remark,created_at) VALUES (?,?,?,?,?)').run(id, pm, status === 'approved' ? 'approve' : 'reject', remark || '', now);
};
entry(jarir, -3, 'Built the login form', 'Validation and error states done. Waiting on API keys.', ['wfh'], 'approved', 'Good progress');
entry(fayiz, -3, 'Payment API tests', 'Wrote 14 tests for the payments module.', ['office'], 'approved');
entry(jarir, -2, 'Fixed 3 header bugs', 'Mobile menu, focus ring, logo scaling.', ['office'], 'approved');
entry(fayiz, -2, 'Out of office', '', ['leave'], 'approved');
entry(jarir, -1, 'Started the dashboard page', 'Layout skeleton and chart placeholders.', ['office'], 'pending');
entry(fayiz, -1, 'CMS import script', 'Imported 40 pages, 12 failed.', ['site'], 'rejected', 'Please list the 12 failed pages in the details.');
entry(jarir, 0, 'Dashboard charts', 'Wired the first two charts.', ['office'], 'pending');
db.prepare('INSERT INTO deadlines(project_id,date,title,note,done,created_by,created_at) VALUES (?,?,?,?,0,?,?)').run(project, d(4), 'Design review', 'Send the deck to the client by 5 pm', pm, now);
db.prepare('INSERT INTO deadlines(project_id,date,title,note,done,created_by,created_at) VALUES (?,?,?,?,0,?,?)').run(project, d(12), 'Staging launch', '', pm, now);
db.prepare('INSERT INTO deadlines(project_id,date,title,note,done,created_by,created_at) VALUES (?,?,?,?,1,?,?)').run(project, d(-5), 'Kick-off', '', pm, now);

console.log('Demo data created. Every account uses the password: ' + PASSWORD);
console.log('  admin@pmtool.local   Administrator');
console.log('  priya@acme.test      Project manager');
console.log('  sam@acme.test        Stakeholder');
console.log('  jarir@acme.test      Team member');
console.log('  fayiz@acme.test      Team member');
