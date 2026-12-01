// Shops, users and logs
const express = require('express');
const bcrypt = require('bcryptjs');
const { q, one, tx } = require('../db');
const { allow, adminOnly, newPin, checkPassword } = require('../auth');
const { fail, text, int, log, isBoss, email, sendExcel } = require('../util');
const mailer = require('../mailer');
const { foldMain } = require('../stock');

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
// Only an admin may add shops and users.
const adminAdds = (req, res, next) => (req.user.role === 'admin' ? next() : fail('Only an admin can do this', 403));

router.post('/shops', adminAdds, async (req, res) => {
  const row = await one('INSERT INTO shops (name, address, phone, gstin) VALUES ($1,$2,$3,$4) RETURNING *', shopFields(req.body));
  await tx((c) => foldMain(c, req.user.id));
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
    await foldMain(c, req.user.id); // down to one shop: its storage takes over the main storage
    await log(req, 'shop.remove', shop.name, req.user.id, c);
  });
  res.json({ ok: true });
});

// ---- Users. Anyone who is not an admin can neither see nor touch admin accounts. ----
const ROLES = ['admin', 'owner', 'shopkeeper', 'shop_storage', 'main_storage'];

// `current` is the user being edited. The admin role is given by the server only.
async function userFields(req, current) {
  const b = req.body;
  const role = b.role;
  if (current?.role === 'admin' && role !== 'admin') fail('The admin role cannot be changed');
  if (role === 'admin' && current?.role !== 'admin') fail('There is only one admin account, created by the server');
  if (!ROLES.includes(role)) fail('Choose a valid role');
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
  res.json(await q(`SELECT u.id, u.name, u.username, u.email, u.role, u.shop_id, s.name AS shop_name${req.user.role === 'admin' ? ", u.lock_at, u.pin_hash<>'' AS has_pin" : ''} FROM users u
    LEFT JOIN shops s ON s.id=u.shop_id WHERE u.active ${req.user.role === 'admin' ? '' : "AND u.role<>'admin'"} ORDER BY u.name`));
});
router.post('/users', adminAdds, async (req, res) => {
  const f = await userFields(req);
  if (!f.password) fail('Password is required');
  const row = await one('INSERT INTO users (name, username, password_hash, role, shop_id, email) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [f.name, f.username, await bcrypt.hash(f.password, 10), f.role, f.shopId, f.email]);
  await q('DELETE FROM login_failures WHERE username=$1', [f.username]); // a new user starts unlocked
  await log(req, 'user.add', `${f.username} (${f.role})`);
  res.status(201).json(row);
});
// An owner may change only the password and email of a user.
async function ownerEdit(req, res, u) {
  const b = req.body;
  const same = (key, current) => b[key] === undefined || String(b[key] ?? '') === String(current ?? '');
  if (!same('name', u.name) || !same('username', u.username) || !same('role', u.role) || (b.shop_id && !same('shop_id', u.shop_id))) {
    fail('You can change only the password and email', 403);
  }
  const password = String(b.password || '');
  if (password && password.length < 8) fail('Password needs at least 8 characters');
  const value = b.email === undefined ? u.email : email(b.email);
  const hash = password ? await bcrypt.hash(password, 10) : u.password_hash;
  const signOut = password && u.id !== req.user.id ? 1 : 0;
  await q('UPDATE users SET password_hash=$1, email=$2, token_version=token_version+$3 WHERE id=$4', [hash, value, signOut, u.id]);
  await log(req, 'user.edit', `${u.username} (password/email)`);
  res.json({ ok: true });
}
router.put('/users/:id', allow(), async (req, res) => {
  const u = await target(req);
  if (req.user.role !== 'admin') return ownerEdit(req, res, u);
  const f = await userFields(req, u);
  const hash = f.password ? await bcrypt.hash(f.password, 10) : u.password_hash;
  await q(`UPDATE users SET name=$1, username=$2, password_hash=$3, role=$4::text, shop_id=$5, token_version=token_version+$6, email=$8,
    lock_at=CASE WHEN $4::text='admin' THEN NULL ELSE lock_at END WHERE id=$7`,
    [f.name, f.username, hash, f.role, f.shopId, f.password && u.id !== req.user.id ? 1 : 0, u.id, req.body.email === undefined ? u.email : f.email]);
  if (f.password) await q('DELETE FROM login_failures WHERE username=$1', [f.username]);
  await log(req, 'user.edit', f.username);
  res.json({ ok: true });
});
router.delete('/users/:id', adminOnly, async (req, res) => {
  const u = await target(req);
  if (u.id === req.user.id) fail('You cannot remove your own account');
  await q('UPDATE users SET active=FALSE, token_version=token_version+1 WHERE id=$1', [u.id]);
  await log(req, 'user.remove', u.username);
  res.json({ ok: true });
});

// Lock a user from a date and time (ISO, with time zone), or unlock with null.
router.put('/users/:id/lock', adminOnly, async (req, res) => {
  const u = await target(req);
  if (u.role === 'admin') fail('An admin account cannot be locked');
  let at = null;
  if (req.body.lock_at !== null) {
    const value = String(req.body.lock_at || '');
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value) || Number.isNaN(Date.parse(value))) fail('Choose a date and time');
    at = new Date(value);
  }
  await q('UPDATE users SET lock_at=$1 WHERE id=$2', [at, u.id]);
  await log(req, at ? 'user.lock' : 'user.unlock', at ? `${u.username} from ${at.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}` : u.username);
  res.json({ ok: true });
});

// The admin sets, changes or removes (null) any user's PIN.
router.put('/users/:id/pin', adminOnly, async (req, res) => {
  const u = await target(req);
  if (u.role === 'admin') fail('The admin signs in with a password only');
  const hash = req.body.pin === null ? '' : await newPin(req.body.pin);
  await q('UPDATE users SET pin_hash=$1 WHERE id=$2', [hash, u.id]);
  await q('DELETE FROM login_failures WHERE username=$1', [u.username]);
  await log(req, hash ? 'user.pin.set' : 'user.pin.remove', u.username);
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

// ---- Admin-only permanent clean-up ----
// A full copy of the bills, to download before deleting them (GST records normally have to be kept).
router.get('/admin/sales-backup', adminOnly, async (req, res) => {
  const rows = await q(`
    SELECT b.bill_no AS doc, 'Invoice' AS type, b.status, b.created_at, b.shop_name, b.shop_gstin, b.customer_name, b.customer_phone,
      b.payment_mode, i.name, i.combo, i.hsn, i.qty, i.price, i.gst_rate, i.taxable, i.cgst, i.sgst, i.igst, i.total
    FROM bills b JOIN bill_items i ON i.bill_id=b.id
    UNION ALL
    SELECT r.credit_no, 'Credit note', b.bill_no, r.created_at, b.shop_name, b.shop_gstin, b.customer_name, b.customer_phone,
      r.refund_mode, i.name, i.combo, i.hsn, ri.qty, i.price, i.gst_rate, -ri.taxable, -ri.cgst, -ri.sgst, -ri.igst, -ri.total
    FROM returns r JOIN bills b ON b.id=r.bill_id JOIN return_items ri ON ri.return_id=r.id JOIN bill_items i ON i.id=ri.bill_item_id
    ORDER BY created_at, doc`);
  await log(req, 'sales.backup', `${rows.length} lines`);
  const columns = [['Document no', 'doc'], ['Type', 'type', 12], ['Status / against bill', 'status', 20], ['Date', 'date', 22], ['Shop', 'shop_name'], ['GSTIN', 'shop_gstin'],
    ['Customer', 'customer_name'], ['Phone', 'customer_phone', 14], ['Payment', 'payment_mode', 10], ['Item', 'name'], ['Combo', 'combo'], ['HSN', 'hsn', 8], ['Qty', 'qty', 6],
    ['MRP', 'price', 10], ['GST %', 'gst_rate', 7], ['Taxable', 'taxable', 12], ['CGST', 'cgst', 10], ['SGST', 'sgst', 10], ['IGST', 'igst', 10], ['Total', 'total', 12]];
  await sendExcel(res, 'all-sales-backup.xlsx', columns,
    rows.map((r) => ({ ...r, date: r.created_at.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) })));
});
// Deletes every bill and credit note. Stock is not changed, and bill numbers carry on so none is ever reused.
router.post('/admin/clear-sales', adminOnly, async (req, res) => {
  if (req.body.confirm !== 'DELETE') fail('Confirmation is required');
  const deleted = await tx(async (c) => {
    await c.query('LOCK TABLE bills, returns IN EXCLUSIVE MODE');
    // The money is still in the counter even when its bills are deleted.
    await q(`INSERT INTO cash_entries (shop_id, kind, amount, note, created_by, created_at)
      SELECT l.shop_id, 'kept', SUM(l.amount), 'Cash from deleted sales', $1, s.cash_since
      FROM cash_lines l JOIN shops s ON s.id=l.shop_id
      WHERE l.kind IN ('sale','cancel','refund') AND l.created_at>=s.cash_since
      GROUP BY l.shop_id, s.cash_since HAVING SUM(l.amount)<>0`, [req.user.id], c);
    await c.query('DELETE FROM return_items');
    await c.query('DELETE FROM returns');
    await c.query('DELETE FROM bill_items');
    const { rowCount } = await c.query('DELETE FROM bills');
    await log(req, 'sales.clear', `${rowCount} bills deleted`, req.user.id, c);
    return rowCount;
  });
  res.json({ deleted });
});
// Deletes the stock movement history. Stock quantities are not changed.
router.post('/admin/clear-movements', adminOnly, async (req, res) => {
  if (req.body.confirm !== 'DELETE') fail('Confirmation is required');
  const deleted = await tx(async (c) => {
    const { rowCount } = await c.query('DELETE FROM movements');
    await log(req, 'movements.clear', `${rowCount} entries deleted`, req.user.id, c);
    return rowCount;
  });
  res.json({ deleted });
});

// Every table this app creates, read from the schema, so nothing else in the database is ever touched.
const TABLES = [...require('fs').readFileSync(require('path').join(__dirname, '../schema.sql'), 'utf8')
  .matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]);

// The kill switch: delete all data. Only the admin account that asks remains.
router.post('/admin/factory-reset', adminOnly, async (req, res) => {
  if (req.body.confirm !== 'DELETE ALL') fail('Type DELETE ALL to confirm');
  await checkPassword(req, req.body.password);
  await tx(async (c) => {
    const me = await one('SELECT * FROM users WHERE id=$1 FOR UPDATE', [req.user.id], c);
    // ID numbers keep counting on, so an old sign-in or bill number can never point at new data.
    await q(`TRUNCATE ${TABLES.join(', ')}`, [], c);
    await q(`INSERT INTO users (id, name, username, password_hash, role, token_version, email) VALUES ($1,$2,$3,$4,'admin',$5,$6)`,
      [me.id, me.name, me.username, me.password_hash, me.token_version, me.email], c);
  });
  console.log(`All data deleted by admin "${req.user.username}"`);
  res.json({ ok: true });
});

router.get('/logs', adminOnly, async (req, res) => {
  res.json(await q(`SELECT l.id, l.action, l.detail, l.ip, l.created_at, u.name AS user_name
    FROM logs l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 500`));
});

module.exports = router;
