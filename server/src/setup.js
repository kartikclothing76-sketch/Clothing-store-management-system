// Creates the tables and the first admin account.
const bcrypt = require('bcryptjs');
const { pool, one, q, migrate } = require('./db');

(async () => {
  await migrate();
  if (await one(`SELECT 1 FROM users WHERE role='admin' AND active`)) return console.log('Tables ready. An admin already exists.');
  const username = (process.env.ADMIN_USERNAME || 'admin').toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  if (password.length < 8) throw new Error('Set ADMIN_PASSWORD (at least 8 characters) in server/.env');
  await q(`INSERT INTO users (name, username, password_hash, role) VALUES ('Administrator',$1,$2,'admin')`, [username, await bcrypt.hash(password, 10)]);
  console.log(`Tables ready. Admin "${username}" created.`);
})().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => pool.end());
