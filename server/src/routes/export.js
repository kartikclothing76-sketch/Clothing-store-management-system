// Excel downloads for every list, and the monthly / yearly file with everything.
const express = require('express');
const { q, one } = require('../db');
const { allow, adminOnly } = require('../auth');
const { fail, today, shopScope, actorName, log } = require('../util');
const { sendWorkbook, when } = require('../workbook');
const { viewPlace } = require('./inventory');
const report = require('../report');
const mailer = require('../mailer');

const router = express.Router();
const bosses = allow();
const col = (list) => list.map((c) => c.split('|')).map(([header, key, width]) => [header, key, Number(width) || 18]);
const dated = (rows) => rows.map((r) => ({ ...r, at: when(r.created_at) }));
const send = (res, name, sheets) => sendWorkbook(res, `${name}-${today()}.xlsx`, sheets);
const ownShop = (req) => shopScope(req.user, req.query.shop_id, { required: false });

router.get('/export/products', allow('shopkeeper', 'main_storage'), async (req, res) => {
  const products = await q(`SELECT c.name AS category, c.hsn, p.name, p.size, p.price, p.barcode FROM products p JOIN categories c ON c.id=p.category_id
    WHERE p.active ORDER BY c.name, p.name, p.size`);
  const combos = await q(`SELECT cb.name AS combo, cb.price, p.name, p.size, ci.qty FROM combos cb JOIN combo_items ci ON ci.combo_id=cb.id
    JOIN products p ON p.id=ci.product_id WHERE cb.active ORDER BY cb.name, p.name`);
  await send(res, 'products', [
    { name: 'Products', columns: col(['Category|category', 'Product|name|28', 'Size|size|8', 'MRP|price|10', 'Barcode|barcode', 'HSN|hsn|8']), rows: products },
    { name: 'Categories', columns: col(['Category|name|24', 'HSN|hsn|8']), rows: await q('SELECT name, hsn FROM categories WHERE active ORDER BY name') },
    { name: 'Combos', columns: col(['Combo|combo|28', 'Combo price|price|14', 'Product|name|28', 'Size|size|8', 'Qty|qty|6']), rows: combos },
  ]);
});

router.get('/export/movements', async (req, res) => {
  const [location, shopId] = viewPlace(req.user, req.query.location, req.query.shop_id);
  const rows = await q(`SELECT m.created_at, m.kind, m.note, p.name || ' ' || p.size AS item, ${actorName(req.user)} AS user_name,
      CASE WHEN m.kind='adjust' THEN m.qty WHEN m.to_location=$1 AND m.to_shop=$2 THEN m.qty ELSE -m.qty END AS change
    FROM movements m JOIN products p ON p.id=m.product_id JOIN users u ON u.id=m.user_id
    WHERE (m.to_location=$1 AND m.to_shop=$2) OR (m.from_location=$1 AND m.from_shop=$2) ORDER BY m.id DESC`, [location, shopId]);
  await send(res, `stock-movements-${location}`, [{ name: 'Movements', columns: col(['Date|at|22', 'Item|item|28', 'Type|kind', 'Change|change|10', 'By|user_name', 'Note|note|34']), rows: dated(rows) }]);
});

router.get('/export/requests', allow('shopkeeper', 'shop_storage'), async (req, res) => {
  const rows = await q(`SELECT r.*, p.name || ' ' || p.size AS item, s.name AS shop, ${actorName(req.user)} AS user_name FROM requests r
    JOIN products p ON p.id=r.product_id JOIN shops s ON s.id=r.shop_id JOIN users u ON u.id=r.created_by
    WHERE ($1::int IS NULL OR r.shop_id=$1) ORDER BY r.id DESC`, [ownShop(req)]);
  await send(res, 'stock-requests', [{ name: 'Requests', columns: col(['Date|at|22', 'Shop|shop', 'Item|item|28', 'Asked|qty|8', 'Sent|sent_qty|8', 'Status|status|10', 'By|user_name']), rows: dated(rows) }]);
});

router.get('/export/bills', allow('shopkeeper'), async (req, res) => {
  const rows = await q(`SELECT * FROM bills WHERE ($1::int IS NULL OR shop_id=$1) ORDER BY id DESC`, [ownShop(req)]);
  await send(res, 'bills', [{ name: 'Bills', columns: col(['Bill no|bill_no|20', 'Date|at|22', 'Shop|shop_name', 'Customer|customer_name', 'Phone|customer_phone', 'Payment|payment_mode|10',
    'Status|status|10', 'Discount|discount|12', 'Taxable|taxable|12', 'CGST|cgst|10', 'SGST|sgst|10', 'IGST|igst|10', 'Total|total|12']), rows: dated(rows) }]);
});

router.get('/export/employees', allow('shopkeeper'), async (req, res) => {
  const shopId = ownShop(req);
  const people = await q(`SELECT e.*, s.name AS shop FROM employees e JOIN shops s ON s.id=e.shop_id
    WHERE s.active AND ($1::int IS NULL OR e.shop_id=$1) ORDER BY s.name, e.name`, [shopId]);
  const leaves = await q(`SELECT l.from_date, l.to_date, l.half_day, l.reason, e.code, e.name, s.name AS shop FROM leaves l JOIN employees e ON e.id=l.employee_id
    JOIN shops s ON s.id=e.shop_id WHERE ($1::int IS NULL OR e.shop_id=$1) ORDER BY l.from_date DESC`, [shopId]);
  await send(res, 'employees', [
    { name: 'Employees', columns: col(['Shop|shop', 'Code|code|10', 'Name|name|26', 'Phone|phone', 'Designation|designation', 'Salary|salary|12', 'Paid leaves|paid_leaves|12', 'Joined|join_date|12', 'Left|left_date|12']), rows: people },
    { name: 'Leave', columns: col(['Shop|shop', 'Code|code|10', 'Name|name|26', 'From|from_date|12', 'To|to_date|12', 'Half day|half|10', 'Reason|reason|34']), rows: leaves.map((l) => ({ ...l, half: l.half_day ? 'Yes' : '' })) },
  ]);
});

// The same rule as the Users page: only an admin ever sees admin accounts.
router.get('/export/users', bosses, async (req, res) => {
  const rows = await q(`SELECT u.name, u.username, u.email, u.role, s.name AS shop FROM users u LEFT JOIN shops s ON s.id=u.shop_id
    WHERE u.active ${req.user.role === 'admin' ? '' : "AND u.role<>'admin'"} ORDER BY u.name`);
  await send(res, 'users', [{ name: 'Users', columns: col(['Name|name|24', 'Username|username', 'Email|email|28', 'Role|role', 'Shop|shop']), rows }]);
});
router.get('/export/shops', bosses, async (req, res) => {
  const rows = await q('SELECT name, address, phone, gstin FROM shops WHERE active ORDER BY name');
  await send(res, 'shops', [{ name: 'Shops', columns: col(['Name|name|24', 'Address|address|40', 'Phone|phone', 'GSTIN|gstin|20']), rows }]);
});
router.get('/export/logs', adminOnly, async (req, res) => {
  const rows = await q(`SELECT l.created_at, l.action, l.detail, l.ip, u.name AS user_name FROM logs l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 50000`);
  await send(res, 'system-logs', [{ name: 'Logs', columns: col(['Date|at|22', 'User|user_name', 'Action|action', 'Detail|detail|50', 'IP|ip']), rows: dated(rows) }]);
});

// ---- Monthly and yearly file ----
router.get('/export/period', bosses, async (req, res) => {
  const p = report.period(req.query);
  const out = await report.file(p, req.user);
  await log(req, 'data.export', p.key);
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${out.name}"` }).send(out.content);
});
/** The month and year that just ended and have data: the app downloads these by itself. */
router.get('/export/due', bosses, async (req, res) => {
  const due = [];
  for (const choice of report.ended()) {
    const p = report.period(choice);
    if (await report.hasData(p)) due.push({ ...choice, key: p.key, emailed: Boolean(await one('SELECT 1 FROM report_mail WHERE key=$1 AND sent_at IS NOT NULL', [p.key])) });
  }
  res.json(due);
});
router.post('/export/email', bosses, async (req, res) => {
  if (!mailer.configured()) fail('Email is not set up on the server yet (see Settings)');
  if (!req.user.email) fail('Save your own email address in Settings first');
  const p = report.period(req.body);
  try { await report.mail(p, req.user, mailer.send); }
  catch (e) { console.error('Data email failed:', e.message); fail('The email could not be sent. Check the server log and your email settings.', 502); }
  await log(req, 'data.email', p.key);
  res.json({ ok: true });
});

module.exports = router;
