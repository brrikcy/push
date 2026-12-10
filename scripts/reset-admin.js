'use strict';
// Usage: npm run reset-admin -- you@example.com
// Sets (or creates) the administrator account and prints a new temporary password.
// Works on whichever database the app uses: a local file by default, or your hosted one if
// DATABASE_URL and DATABASE_AUTH_TOKEN are set in this terminal.
const { open, defaultTarget } = require('../lib/db');
const A = require('../lib/auth');

(async () => {
  const email = (process.argv[2] || 'admin@pmtool.local').toLowerCase();
  const db = await open(defaultTarget());
  const temp = A.tempPassword(14);
  const admin = await db.prepare("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1").get();
  if (admin) {
    await db.prepare('UPDATE users SET email=?, pw_hash=?, must_change=1, active=1 WHERE id=?').run(email, A.hashPassword(temp), admin.id);
    await A.destroyUserSessions(db, admin.id);
  } else {
    await db.prepare("INSERT INTO users(workspace_id,email,name,role,pw_hash,must_change,active,created_at) VALUES (NULL,?,?, 'admin',?,1,1,?)")
      .run(email, 'Administrator', A.hashPassword(temp), Date.now());
  }
  console.log('Administrator login is now:\n  Email:    ' + email + '\n  Password: ' + temp + '\n(You will be asked to change it at first sign-in.)');
  db.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
