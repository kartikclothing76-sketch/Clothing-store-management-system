// Shops, users and logs
const express = require('express');
const bcrypt = require('bcryptjs');
const { q, one, tx } = require('../db');
const { allow, adminOnly } = require('../auth');
const { fail, text, int, log, isBoss, email } = require('../util');
const mailer = require('../mailer');

const router = express.Router();

router.get('/shops', async (req, res) => {
  const own = req.user.role === 'shopkeeper' || req.user.role === 'shop_storage';
  res.json(await q(`SELECT id, name, address, phone, gstin FROM shops WHERE active ${own ? 'AND id=$1' : ''} ORDER BY name`,
    own ? [req.user.shop_id] : []));
});

const shopFields = (b) => {
  const gstin = text(b.gstin, 'GSTIN', { required: false, max: 15 }).toUpperCase();
  if (gstin && !/^\d{2}[A-Z0-9]{13}$/.test(gstin)) fail('GSTIN must be 15 characters, starting with the 2-digit state code');
  return [text(b.name, 'Shop name'), text(b.address, 'Address', { required: false, max: 300 }), text(b.phone, 'Phone', { required: false, max: 20 }), gstin];
};
router.post('/shops', allow(), async (req, res) => {
  const row = await one('INSERT INTO shops (name, address, phone, gstin) VALUES ($1,$2,$3,$4) RETURNING *', shopFields(req.body));
  await log(req, 'shop.add', row.name);
  res.status(201).json(row);
});
router.put('/shops/:id', allow(), async (req, res) => {
  const row = await one('UPDATE shops SET name=$1, address=$2, phone=$3, gstin=$4 WHERE id=$5 AND active RETURNING *',
    [...shopFields(req.body), int(req.params.id, 'Shop')]);
  if (!row) fail('Shop not found', 404);
  await log(req, 'shop.edit', row.name);
  res.json(row);
});
// Removing a shop keeps its bills and history; it only deactivates it.
router.delete('/shops/:id', allow(), async (req, res) => {
  const id = int(req.params.id, 'Shop');
  await tx(async (c) => {
    const shop = await one('SELECT * FROM shops WHERE id=$1 AND active FOR UPDATE', [id], c);
    if (!shop) fail('Shop not found', 404);
    const { n } = await one(`SELECT COALESCE(SUM(qty),0)::int AS n FROM stock WHERE shop_id=$1 AND location<>'main'`, [id], c);
    if (n > 0) fail(`This shop still holds ${n} pieces. Clear its stock (Stock > Adjust) before removing it.`, 409);
    await q('UPDATE shops SET active=FALSE WHERE id=$1', [id], c);
    await q('UPDATE users SET active=FALSE, token_version=token_version+1 WHERE shop_id=$1', [id], c);
    await q(`UPDATE requests SET status='rejected', closed_at=now() WHERE shop_id=$1 AND status='pending'`, [id], c);
    await q('UPDATE alerts SET resolved_at=now() WHERE shop_id=$1 AND resolved_at IS NULL', [id], c);
    await log(req, 'shop.remove', shop.name, req.user.id, c);
  });
  res.json({ ok: true });
});

// ---- Users. Anyone who is not an admin can neither see nor touch admin accounts. ----
const ROLES = ['admin', 'owner', 'shopkeeper', 'shop_storage', 'main_storage'];

async function userFields(req) {
  const b = req.body;
  const role = b.role;
  if (!ROLES.includes(role) || (role === 'admin' && req.user.role !== 'admin')) fail('Choose a valid role');
  let shopId = null;
  if (role === 'shopkeeper' || role === 'shop_storage') {
    shopId = int(b.shop_id, 'Shop');
    if (!(await one('SELECT 1 FROM shops WHERE id=$1 AND active', [shopId]))) fail('Shop not found');
  }
  const username = text(b.username, 'Username', { max: 40 }).toLowerCase();
  if (!/^[a-z0-9._-]{3,}$/.test(username)) fail('Username: at least 3 letters, numbers, dot, dash or underscore');
  const password = String(b.password || '');
  if (password && password.length < 8) fail('Password needs at least 8 characters');
  return { name: text(b.name, 'Name'), username, role, shopId, password, email: email(b.email) };
}
async function target(req) {
  const u = await one('SELECT * FROM users WHERE id=$1 AND active', [int(req.params.id, 'User')]);
  if (!u || (u.role === 'admin' && req.user.role !== 'admin')) fail('User not found', 404);
  return u;
}

router.get('/users', allow(), async (req, res) => {
  if (!isBoss(req.user)) fail('Forbidden', 403);
  res.json(await q(`SELECT u.id, u.name, u.username, u.email, u.role, u.shop_id, s.name AS shop_name FROM users u
    LEFT JOIN shops s ON s.id=u.shop_id WHERE u.active ${req.user.role === 'admin' ? '' : "AND u.role<>'admin'"} ORDER BY u.name`));
});
router.post('/users', allow(), async (req, res) => {
  const f = await userFields(req);
  if (!f.password) fail('Password is required');
  const row = await one('INSERT INTO users (name, username, password_hash, role, shop_id, email) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [f.name, f.username, await bcrypt.hash(f.password, 10), f.role, f.shopId, f.email]);
  await log(req, 'user.add', `${f.username} (${f.role})`);
  res.status(201).json(row);
});
router.put('/users/:id', allow(), async (req, res) => {
  const u = await target(req);
  const f = await userFields(req);
  if (u.id === req.user.id && f.role !== u.role) fail('You cannot change your own role');
  const hash = f.password ? await bcrypt.hash(f.password, 10) : u.password_hash;
  await q('UPDATE users SET name=$1, username=$2, password_hash=$3, role=$4, shop_id=$5, token_version=token_version+$6, email=$8 WHERE id=$7',
    [f.name, f.username, hash, f.role, f.shopId, f.password && u.id !== req.user.id ? 1 : 0, u.id, req.body.email === undefined ? u.email : f.email]);
  await log(req, 'user.edit', f.username);
  res.json({ ok: true });
});
router.delete('/users/:id', allow(), async (req, res) => {
  const u = await target(req);
  if (u.id === req.user.id) fail('You cannot remove your own account');
  await q('UPDATE users SET active=FALSE, token_version=token_version+1 WHERE id=$1', [u.id]);
  await log(req, 'user.remove', u.username);
  res.json({ ok: true });
});

// Anyone may set their own email address for alerts.
router.put('/my-email', async (req, res) => {
  const value = email(req.body.email);
  await q('UPDATE users SET email=$1 WHERE id=$2', [value, req.user.id]);
  await log(req, 'email.change');
  res.json({ ok: true });
});
router.get('/email-status', allow(), (req, res) => res.json({ configured: mailer.configured() }));
router.post('/email-test', allow(), async (req, res) => {
  if (!mailer.configured()) fail('Email is not set up on the server yet');
  if (!req.user.email) fail('Save your own email address first');
  try { await mailer.send({ to: req.user.email, subject: 'FashionStore test email', text: 'Email alerts are working.' }); }
  catch (e) { console.error('Test email failed:', e.message); fail('The email could not be sent. Check the server log and your email settings.', 502); }
  res.json({ ok: true });
});

router.get('/logs', adminOnly, async (req, res) => {
  res.json(await q(`SELECT l.id, l.action, l.detail, l.ip, l.created_at, u.name AS user_name
    FROM logs l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 500`));
});

module.exports = router;
