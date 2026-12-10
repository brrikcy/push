'use strict';
// Usage: npm run reset-admin -- you@example.com
// Sets (or creates) the administrator account and prints a new temporary password.
const path = require('path');
const { open } = require('../lib/db');
const A = require('../lib/auth');

const email = (process.argv[2] || 'admin@pmtool.local').toLowerCase();
const db = open(process.env.DB_FILE || path.join(__dirname, '..', 'data', 'app.db'));
const temp = A.tempPassword(14);
const admin = db.prepare("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1").get();
if (admin) {
  db.prepare('UPDATE users SET email=?, pw_hash=?, must_change=1, active=1 WHERE id=?').run(email, A.hashPassword(temp), admin.id);
  A.destroyUserSessions(db, admin.id);
} else {
  db.prepare("INSERT INTO users(workspace_id,email,name,role,pw_hash,must_change,active,created_at) VALUES (NULL,?,?, 'admin',?,1,1,?)")
    .run(email, 'Administrator', A.hashPassword(temp), Date.now());
}
console.log('Administrator login is now:\n  Email:    ' + email + '\n  Password: ' + temp + '\n(You will be asked to change it at first sign-in.)');
