require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');

types.setTypeParser(1700, Number); // numeric
types.setTypeParser(20, Number);   // bigint
types.setTypeParser(1082, (v) => v); // date stays "YYYY-MM-DD"

// Hosted databases give an address with "sslmode=require". The driver already checks the certificate fully for that,
// and warns that a later version will not. Asking for the full check by name keeps it, without the warning.
const address = (url) => (url && !url.includes('uselibpqcompat=true') ? url.replace(/([?&]sslmode=)(prefer|require|verify-ca)(?=&|$)/, '$1verify-full') : url);

const pool = new Pool({
  connectionString: address(process.env.DATABASE_URL),
  options: '-c timezone=Asia/Kolkata',
  // Opening a connection to a hosted database is slow, so keep idle ones for a while.
  idleTimeoutMillis: 4 * 60 * 1000,
  keepAlive: true,
  // A dead connection must fail, not leave the screen waiting.
  connectionTimeoutMillis: 20000,
  query_timeout: 30000,
});
// Hosted databases close idle connections when they sleep. Without this handler that would stop the server.
pool.on('error', (e) => console.error('Idle database connection closed:', e.message));

const q = async (sql, params, client = pool) => (await client.query(sql, params)).rows;
const one = async (sql, params, client = pool) => (await q(sql, params, client))[0];

async function tx(fn) {
  const client = await pool.connect();
  let broken;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch((err) => { broken = err; });
    throw e;
  } finally {
    client.release(broken); // a connection that cannot roll back is thrown away
  }
}

async function migrate() {
  await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  // Products created before barcodes existed get an in-store code.
  const { ean13 } = require('./barcode');
  for (const p of await q("SELECT id FROM products WHERE barcode=''")) {
    await q('UPDATE products SET barcode=$1 WHERE id=$2', [ean13(p.id), p.id]);
  }
  await oneAdmin();
}

/** There is exactly one admin account, and only the server (setup) creates it. */
async function oneAdmin() {
  const admins = await q(`SELECT id, username FROM users WHERE role='admin' AND active ORDER BY id`);
  if (admins.length > 1) {
    const wanted = (process.env.ADMIN_USERNAME || 'admin').toLowerCase();
    const keep = admins.find((a) => a.username === wanted) || admins[0];
    const others = admins.filter((a) => a !== keep);
    await q(`UPDATE users SET role='owner', token_version=token_version+1 WHERE id = ANY($1)`, [others.map((a) => a.id)]);
    const detail = `Kept "${keep.username}". Changed to owner: ${others.map((a) => a.username).join(', ')}`;
    await q(`INSERT INTO logs (action, detail) VALUES ('admin.single', $1)`, [detail]);
    console.log(`Only one admin is allowed. ${detail}`);
  }
  await q(`CREATE UNIQUE INDEX IF NOT EXISTS users_one_admin ON users (role) WHERE role='admin' AND active`);
}

module.exports = { pool, q, one, tx, migrate, address };
