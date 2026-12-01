// Runs against an EMPTY throwaway database: TEST_DATABASE_URL=postgres://... npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');

if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL to an empty test database');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123';

const bcrypt = require('bcryptjs');
const { pool, q, migrate } = require('../src/db');
const app = require('../src/app');
const { splitCombo, lineAmounts, financialYear, returnAmounts } = require('../src/billing');
const { deductions, cappedPfWage } = require('../src/payroll');
const { ean13 } = require('../src/barcode');
const mailer = require('../src/mailer');
const { slip } = require('../src/salary');
const report = require('../src/report');
const { foldMain } = require('../src/stock');
const { tx } = require('../src/db');

let server, base;
const tokens = {};
const ids = {};

async function call(who, method, url, body, expected) {
  const isForm = body instanceof FormData;
  const res = await fetch(base + url, {
    method,
    headers: { ...(who && { Authorization: `Bearer ${tokens[who]}` }), ...(!isForm && { 'Content-Type': 'application/json' }) },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  const want = expected ?? (res.status < 300 ? res.status : 200);
  assert.equal(res.status, want, `${who} ${method} ${url} -> ${res.status} ${type.includes('json') ? JSON.stringify(data) : ''}`);
  return data;
}
const login = async (who, password = 'Passw0rd!') => { tokens[who] = (await call(null, 'POST', '/auth/login', { username: who, password })).token; };
const qty = async (location, shop = ids.shop) =>
  (await call('admin', 'GET', `/stock?location=${location}&shop_id=${shop}`)).find((r) => r.product_id === ids.shirt).qty;

before(async () => {
  await migrate();
  assert.equal((await q('SELECT COUNT(*)::int AS n FROM users'))[0].n, 0, 'test database must be empty');
  await q(`INSERT INTO users (name,username,password_hash,role) VALUES ('Secret Admin','admin',$1,'admin')`, [await bcrypt.hash('Passw0rd!', 10)]);
  server = app.listen(0);
  base = `http://localhost:${server.address().port}/api`;
  await login('admin');
});
after(async () => { server.close(); await pool.end(); });

test('GST and salary arithmetic', () => {
  assert.deepEqual(lineAmounts(1050, 1, 0), { rate: 5, discount: 0, total: 105000, cgst: 2500, sgst: 2500, taxable: 100000 });
  assert.equal(lineAmounts(2625, 1, 0).rate, 5);
  assert.equal(lineAmounts(2626, 1, 0).rate, 18);
  assert.equal(lineAmounts(3000, 2, 20).rate, 5);
  assert.equal(financialYear('2027-03-31'), '2627');
  assert.equal(financialYear('2027-04-01'), '2728');
  const e = { salary: 30000, paid_leaves: 2, join_date: '2026-01-01', left_date: null };
  const s = slip(e, [{ from_date: '2026-10-30', to_date: '2026-11-05' }], '2026-11');
  assert.deepEqual([s.leave_days, s.unpaid_days, s.deduction, s.net], [5, 3, 3000, 27000]);
  assert.equal(slip({ ...e, join_date: '2026-11-16' }, [], '2026-11').net, 15000);
});

test('shops and users; owner cannot see admins or logs', async () => {
  ids.shop = (await call('admin', 'POST', '/shops', { name: 'Shop A' })).id;
  ids.other = (await call('admin', 'POST', '/shops', { name: 'Shop B' })).id;
  for (const [username, role, shop_id] of [['owner', 'owner'], ['keeper', 'shopkeeper', ids.shop], ['store', 'shop_storage', ids.shop], ['central', 'main_storage'], ['keeperb', 'shopkeeper', ids.other]]) {
    await call('admin', 'POST', '/users', { name: username, username, role, shop_id, password: 'Passw0rd!' });
    await login(username);
  }
  const seen = await call('owner', 'GET', '/users');
  assert.ok(!seen.some((u) => u.role === 'admin'));
  const adminId = (await call('admin', 'GET', '/users')).find((u) => u.role === 'admin').id;
  await call('owner', 'DELETE', `/users/${adminId}`, null, 404);
  await call('owner', 'POST', '/users', { name: 'x', username: 'xyz', role: 'admin', password: 'Passw0rd!' }, 403);
  await call('owner', 'GET', '/logs', null, 404);
  assert.ok((await call('admin', 'GET', '/logs')).length > 0);
  await call('keeper', 'GET', '/users', null, 403);
  await call('keeper', 'POST', '/shops', { name: 'Nope' }, 403);
  await call(null, 'GET', '/shops', null, 401);
});

test('stock moves down the chain and raises alerts', async () => {
  ids.cat = (await call('keeper', 'POST', '/categories', { name: 'Shirts', hsn: '6205' })).id;
  ids.shirt = (await call('central', 'POST', '/products', { category_id: ids.cat, name: 'Shirt', size: 'M', price: 1050 })).id;
  await call('admin', 'POST', '/stock/receive', { product_id: ids.shirt, qty: 500 });
  await call('admin', 'POST', '/stock/adjust', { location: 'main', product_id: ids.shirt, delta: -1, note: 'damaged' });
  const send = (who, to, n, status) => call(who, 'POST', '/stock/transfer', { to, shop_id: ids.shop, product_id: ids.shirt, qty: n }, status);

  await send('central', 'storage', 120);
  assert.deepEqual([await qty('main'), await qty('storage')], [379, 120]);
  await send('central', 'shop', 1, 403);
  await send('store', 'storage', 1, 403);
  await send('store', 'shop', 121, 409);
  await send('store', 'shop', 15);
  assert.deepEqual([await qty('storage'), await qty('shop')], [105, 15]);
  assert.equal((await call('central', 'GET', '/alerts')).length, 0);

  await send('store', 'shop', 6); // storage 99 -> main manager is told
  const central = await call('central', 'GET', '/alerts');
  assert.deepEqual([central.length, central[0].qty, central[0].location], [1, 99, 'storage']);

  await call('keeper', 'POST', '/requests', { product_id: ids.shirt, qty: 5 });
  const [r] = await call('store', 'GET', '/requests');
  await call('store', 'POST', `/requests/${r.id}/send`, { qty: 5 });
  await call('store', 'POST', `/requests/${r.id}/send`, { qty: 5 }, 409);
  assert.deepEqual([await qty('storage'), await qty('shop')], [94, 26]);
  await send('central', 'storage', 10); // back to 104 -> alert clears
  assert.equal((await call('central', 'GET', '/alerts')).length, 0);
  await call('keeperb', 'GET', `/stock?location=shop&shop_id=${ids.shop}`, null, 403);
  await call('keeper', 'DELETE', `/categories/${ids.cat}`, null, 409);
});

test('billing deducts shop stock, saves the bill, reports and PDFs work', async () => {
  const sell = (n, status) => call('keeper', 'POST', '/bills', { payment_mode: 'UPI', items: [{ product_id: ids.shirt, qty: n }] }, status);
  await sell(100, 409);
  const { id } = await sell(17); // 26 -> 9
  const bill = await call('keeper', 'GET', `/bills/${id}`);
  assert.match(bill.bill_no, /^S\d+\/\d{4}\/00001$/); // the failed bill used no number
  assert.deepEqual([bill.total, bill.taxable, bill.cgst, bill.sgst], [17850, 17000, 425, 425]);
  assert.equal(await qty('shop'), 9);
  const low = await call('store', 'GET', '/alerts');
  assert.deepEqual([low.length, low[0].qty], [1, 9]);
  await call('keeperb', 'GET', `/bills/${id}`, null, 403);
  await call('store', 'GET', '/reports/sales', null, 403);
  for (const format of ['a4', 'thermal']) {
    assert.equal((await call('keeper', 'GET', `/bills/${id}/pdf?format=${format}`)).subarray(0, 4).toString(), '%PDF');
  }
  for (const period of ['day', 'week', 'month', 'year', 'fy']) {
    const r = await call('keeper', 'GET', `/reports/sales?period=${period}`);
    assert.deepEqual([r.summary.bills, r.summary.total], [1, 17850], period);
  }
  assert.ok((await call('keeper', 'GET', '/reports/sales?period=month&format=xlsx')).length > 1000);
  await sell(1); // concurrent selling of the last pieces never goes negative
  const results = await Promise.all([1, 2, 3].map(() => fetch(`${base}/bills`, {
    method: 'POST', headers: { Authorization: `Bearer ${tokens.keeper}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ payment_mode: 'Cash', items: [{ product_id: ids.shirt, qty: 5 }] }),
  }).then((r) => r.status)));
  assert.deepEqual(results.sort(), [201, 409, 409]);
  assert.equal(await qty('shop'), 3);
});

test('dashboard, search and bill list respect roles', async () => {
  for (const period of ['week', 'month', 'year']) {
    const d = await call('keeper', 'GET', `/dashboard?period=${period}`);
    assert.equal(d.sales.current.orders, 3, period);
    assert.equal(d.sales.series.reduce((t, r) => t + r.sales, 0), d.sales.current.sales, period);
    assert.equal(d.stock.trend.at(-1), d.stock.pieces, period);
    assert.equal(d.stock.openingPieces, 0, period); // everything in the test arrived this period
  }
  assert.equal((await call('store', 'GET', '/dashboard')).sales, undefined);
  assert.equal((await call('central', 'GET', '/dashboard')).sales, undefined);
  assert.ok((await call('central', 'GET', '/activity')).every((a) => a.type === 'stock'));
  assert.ok((await call('keeper', 'GET', '/activity')).some((a) => a.type === 'bill'));
  assert.equal((await call('keeperb', 'GET', '/bills')).length, 0);
  assert.equal((await call('keeper', 'GET', '/bills')).length, 3);
  await call('store', 'GET', '/bills', null, 403);
  assert.equal((await call('keeper', 'GET', '/search?q=shirt')).products.length, 1);
  assert.equal((await call('store', 'GET', '/search?q=S1')).bills.length, 0);
  assert.equal((await call('keeper', 'GET', '/search?q=%25%25')).products.length, 0);
});

test('employees, bulk upload, leave and salary', async () => {
  const upload = async (rows, status) => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Report');
    ws.addRow(['Code', 'Name', 'Phone', 'Designation', 'Monthly Salary', 'Paid Leaves Per Month', 'Joining Date (YYYY-MM-DD)']);
    rows.forEach((r) => ws.addRow(r));
    const form = new FormData();
    form.append('file', new Blob([await wb.xlsx.writeBuffer()]), 'e.xlsx');
    return call('keeper', 'POST', '/employees-bulk', form, status);
  };
  const bad = await upload([['E1', 'Asha', '', 'Sales', 30000, 2, '2026-01-01'], ['E2', '', '', '', -1, 2, 'x']], 400);
  assert.match(bad.details[0], /^Row 3/);
  assert.equal((await call('keeper', 'GET', '/employees')).length, 0);
  assert.equal((await upload([['E1', 'Asha', 9876543210, 'Sales', 30000, 2, new Date('2026-01-01')], ['E2', 'Ravi', '', '', 20000, '', '2026-01-01']])).added, 2);
  const emp = (await call('keeper', 'GET', '/employees'))[0];
  await call('keeper', 'POST', `/employees/${emp.id}/leaves`, { from_date: '2026-10-05', to_date: '2026-10-07' });
  await call('keeper', 'POST', `/employees/${emp.id}/leaves`, { from_date: '2026-10-07', to_date: '2026-10-08' }, 409);
  const s = await call('keeper', 'GET', `/salary/${emp.id}?month=2026-10`);
  assert.deepEqual([s.leave_days, s.unpaid_days, s.net], [3, 1, 29032.26]);
  await call('keeper', 'POST', `/salary/${emp.id}/pay`, { month: '2026-10' });
  await call('keeper', 'POST', `/salary/${emp.id}/pay`, { month: '2026-10' }, 409);
  await call('keeper', 'POST', `/employees/${emp.id}/leaves`, { from_date: '2026-10-20', to_date: '2026-10-20' }, 409);
  await call('keeperb', 'GET', `/salary/${emp.id}?month=2026-10`, null, 403);
  await call('store', 'GET', '/employees', null, 403);
  assert.equal((await call('keeper', 'GET', '/salary?month=2026-10')).length, 2);
  assert.ok((await call('keeper', 'GET', '/salary?month=2026-10&format=xlsx')).length > 1000);
  assert.ok((await call('keeper', 'GET', '/employees-template')).length > 1000);
});

test('PF, ESI, half days, barcode digit and refund rounding', () => {
  assert.equal(cappedPfWage(40000, '2026-08'), 15000);
  assert.equal(cappedPfWage(40000, '2026-10'), 25000);
  assert.equal(Math.round(cappedPfWage(20000, '2026-09') * 100) / 100, 17333.33);
  const d = deductions({ salary: 20000, pf: true, eps: true, esi: true }, '2026-10', 20000, 31);
  assert.deepEqual([d.pf_employee, d.eps_employer, d.pf_employer, d.edli, d.esi_employee, d.esi_employer], [2400, 1666, 734, 100, 150, 650]);
  assert.equal(deductions({ salary: 20000, pf: true, eps: false }, '2026-10', 20000, 31).pf_employer, 2400);
  assert.equal(deductions({ salary: 40000, basic: 10000, pf: true, eps: true }, '2026-10', 40000, 31).statutory_wages, 20000); // 50% floor
  assert.equal(deductions({ salary: 5000, esi: true }, '2026-10', 5000, 31).esi_employee, 0); // under Rs 176 a day
  const s = slip({ salary: 30000, paid_leaves: 0, join_date: '2026-01-01' }, [{ from_date: '2026-11-03', to_date: '2026-11-03', half_day: true }], '2026-11');
  assert.deepEqual([s.leave_days, s.deduction, s.net], [0.5, 500, 29500]);
  assert.equal(ean13(1), '2000000000015');
  const item = { qty: 3, total: 100, cgst: 2.38, sgst: 2.38, igst: 0, discount: 0 };
  const parts = [0, 1, 2].map((before) => returnAmounts(item, before, 1));
  assert.deepEqual(['total', 'cgst', 'taxable'].map((k) => parts.reduce((t, x) => t + x[k], 0)), [10000, 238, 9524]);
});

test('returns and same-day cancellation reverse stock and sales', async () => {
  await call('admin', 'POST', '/stock/transfer', { to: 'shop', shop_id: ids.shop, product_id: ids.shirt, qty: 10 });
  const stockBefore = await qty('shop');
  const before = (await call('keeper', 'GET', '/reports/sales')).summary;
  const sell = async (n) => (await call('keeper', 'POST', '/bills', { payment_mode: 'Cash', discount_percent: 7, items: [{ product_id: ids.shirt, qty: n }] })).id;

  const wrong = await sell(2);
  await call('keeperb', 'POST', `/bills/${wrong}/cancel`, { reason: 'x' }, 403);
  await call('keeper', 'POST', `/bills/${wrong}/cancel`, {}, 400);
  await call('keeper', 'POST', `/bills/${wrong}/cancel`, { reason: 'Wrong item' });
  await call('keeper', 'POST', `/bills/${wrong}/cancel`, { reason: 'again' }, 409);
  assert.equal(await qty('shop'), stockBefore);
  assert.deepEqual((await call('keeper', 'GET', '/reports/sales')).summary, before);

  const id = await sell(3);
  const bill = await call('keeper', 'GET', `/bills/${id}`);
  const item = bill.items[0].id;
  const back = (n, restock, status) => call('keeper', 'POST', `/bills/${id}/returns`, { reason: 'Size', refund_mode: 'Cash', items: [{ bill_item_id: item, qty: n, restock }] }, status);
  await back(4, true, 409);
  const first = (await back(1, true)).id;
  assert.equal(await qty('shop'), stockBefore - 2);
  await call('keeper', 'POST', `/bills/${id}/cancel`, { reason: 'x' }, 409);
  const results = await Promise.all([1, 2].map(() => fetch(`${base}/bills/${id}/returns`, {
    method: 'POST', headers: { Authorization: `Bearer ${tokens.keeper}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: 'Damaged', refund_mode: 'UPI', items: [{ bill_item_id: item, qty: 2, restock: false }] }),
  }).then((r) => r.status)));
  assert.deepEqual(results.sort(), [201, 409]); // the same pieces cannot be refunded twice
  assert.equal(await qty('shop'), stockBefore - 2); // damaged pieces are not restocked
  const after = (await call('keeper', 'GET', '/reports/sales')).summary;
  assert.equal(after.bills, before.bills + 1);
  assert.equal(Math.round(after.total * 100), Math.round(before.total * 100)); // fully returned
  assert.equal(Math.round(after.taxable * 100), Math.round(before.taxable * 100));
  const note = await call('keeper', 'GET', `/returns/${first}`);
  assert.match(note.credit_no, /^CN\d+\/\d{4}\/00001$/);
  const full = await call('keeper', 'GET', `/bills/${id}`);
  assert.deepEqual([full.can_return, full.can_cancel, full.returns.length, full.items[0].returned_qty], [false, false, 2, 3]);
  const old = await sell(1);
  await q(`UPDATE bills SET created_at = now() - interval '2 days' WHERE id=$1`, [old]);
  await call('keeper', 'POST', `/bills/${old}/cancel`, { reason: 'late' }, 409);
  assert.ok((await call('keeper', 'GET', '/reports/sales?period=month&format=xlsx')).length > 1000);
  const dash = await call('keeper', 'GET', '/dashboard');
  assert.equal(Math.round(dash.sales.series.reduce((t, r) => t + r.sales, 0) * 100), Math.round(dash.sales.current.sales * 100));
});

test('delivery to another state is billed with IGST', async () => {
  const body = { payment_mode: 'UPI', customer_name: 'Kiran', supply_state: '29', delivery_address: '4 Brigade Road, Bengaluru', items: [{ product_id: ids.shirt, qty: 1 }] };
  await call('keeper', 'POST', '/bills', body, 400); // shop has no GSTIN yet
  await call('admin', 'PUT', `/shops/${ids.shop}`, { name: 'Shop A', gstin: '27ABCDE1234F1Z5' });
  await call('keeper', 'POST', '/bills', { ...body, delivery_address: '' }, 400);
  const bill = await call('keeper', 'GET', `/bills/${(await call('keeper', 'POST', '/bills', body)).id}`);
  assert.deepEqual([bill.igst, bill.cgst, bill.sgst, bill.taxable, bill.total], [50, 0, 0, 1000, 1050]);
  for (const format of ['a4', 'thermal']) assert.equal((await call('keeper', 'GET', `/bills/${bill.id}/pdf?format=${format}`)).subarray(0, 4).toString(), '%PDF');
  const local = await call('keeper', 'GET', `/bills/${(await call('keeper', 'POST', '/bills', { ...body, supply_state: '27' })).id}`);
  assert.deepEqual([local.igst, local.cgst, local.supply_state], [0, 25, '']);
});

test('barcodes are generated, unique and searchable', async () => {
  const list = await call('keeper', 'GET', '/products');
  const shirt = list.find((p) => p.id === ids.shirt);
  assert.equal(shirt.barcode, ean13(ids.shirt));
  await call('central', 'POST', '/products', { category_id: ids.cat, name: 'Shirt', size: 'L', price: 900, barcode: shirt.barcode }, 409);
  const other = await call('central', 'POST', '/products', { category_id: ids.cat, name: 'Shirt', size: 'L', price: 900, barcode: '8901234567894' });
  await call('central', 'PUT', `/products/${other.id}/barcode`, { barcode: shirt.barcode }, 409);
  await call('keeper', 'PUT', `/products/${other.id}/barcode`, { barcode: 'ABCD' }, 403);
  assert.equal((await call('keeper', 'GET', '/search?q=8901234567894')).products.length, 1);
});

test('low stock email goes to the right manager, once, and retries on failure', async () => {
  await call('central', 'PUT', '/my-email', { email: 'central@example.com' });
  await call('store', 'PUT', '/my-email', { email: 'store@example.com' });
  await call('store', 'PUT', '/my-email', { email: 'a@b.com\r\nBcc: x@y.com' }, 400);
  await q('UPDATE alerts SET emailed_at=NULL, email_attempts=0');
  const open = (await q('SELECT location FROM alerts WHERE resolved_at IS NULL')).map((a) => a.location);
  assert.ok(open.length > 0);
  const silent = console.error;
  console.error = () => {};
  assert.equal(await mailer.flushAlerts(async () => { throw new Error('down'); }), 0);
  console.error = silent;
  const mails = [];
  const collect = async (m) => { mails.push(m); };
  await mailer.flushAlerts(collect);
  const expected = [...new Set(open)].map((l) => (l === 'shop' ? 'store@example.com' : 'central@example.com')).sort();
  assert.deepEqual(mails.map((m) => m.to).sort(), expected);
  assert.equal(await mailer.flushAlerts(collect), 0);
  await call('owner', 'POST', '/email-test', {}, 400); // not configured
});

test('PF, ESI and half-day leave through the API', async () => {
  const body = { code: 'P1', name: 'Pooja', salary: 20000, paid_leaves: 0, join_date: '2026-01-01', pf: 'yes', esi: 'yes' };
  await call('keeper', 'POST', '/employees', { ...body, basic: 30000 }, 400);
  await call('keeper', 'POST', '/employees', body);
  const emp = (await call('keeper', 'GET', '/employees')).find((e) => e.code === 'P1');
  await call('keeper', 'POST', `/employees/${emp.id}/leaves`, { from_date: '2026-10-05', to_date: '2026-10-06', half_day: true }, 400);
  await call('keeper', 'POST', `/employees/${emp.id}/leaves`, { from_date: '2026-10-05', to_date: '2026-10-05', half_day: true });
  const s = await call('keeper', 'GET', `/salary/${emp.id}?month=2026-10`);
  assert.deepEqual([s.leave_days, s.deduction, s.pf_employee, s.esi_employee, s.net], [0.5, 322.58, 2361, 148, 17168.42]);
  await call('keeper', 'PUT', `/employees/${emp.id}`, { code: 'P1', name: 'Pooja K', salary: 20000, paid_leaves: 0, join_date: '2026-01-01' });
  assert.equal((await call('keeper', 'GET', '/employees')).find((e) => e.id === emp.id).pf, true); // not silently cleared
  await call('keeper', 'POST', `/salary/${emp.id}/pay`, { month: '2026-10' });
  assert.equal((await call('keeper', 'GET', `/salary/${emp.id}?month=2026-10`)).net, 17168.42);
});

test('owner cannot add shops or users, and edits only password and email', async () => {
  await call('owner', 'POST', '/shops', { name: 'New' }, 403);
  await call('owner', 'POST', '/users', { name: 'n', username: 'newone', role: 'owner', password: 'Passw0rd!' }, 403);
  const u = (await call('owner', 'GET', '/users')).find((x) => x.username === 'central');
  for (const change of [{ name: 'Other' }, { username: 'other' }, { role: 'owner' }, { shop_id: ids.shop }]) {
    await call('owner', 'PUT', `/users/${u.id}`, change, 403);
  }
  await call('owner', 'DELETE', `/users/${u.id}`, null, 404);
  await call('owner', 'PUT', `/users/${u.id}`, { email: 'new@example.com' });
  await call('central', 'GET', '/auth/me'); // email change keeps the session
  await call('owner', 'PUT', `/users/${u.id}`, { password: 'Changed123' });
  await call('central', 'GET', '/auth/me', null, 401);
  await login('central', 'Changed123');
  const after = (await call('admin', 'GET', '/users')).find((x) => x.id === u.id);
  assert.deepEqual([after.name, after.role, after.email], [u.name, u.role, 'new@example.com']);
});

test('only an admin can delete all sales or all movements, and stock stays', async () => {
  const stock = await qty('shop');
  for (const url of ['/admin/clear-sales', '/admin/clear-movements']) {
    await call('owner', 'POST', url, { confirm: 'DELETE' }, 404);
    await call('keeper', 'POST', url, { confirm: 'DELETE' }, 404);
    await call('admin', 'POST', url, {}, 400);
  }
  await call('owner', 'GET', '/admin/sales-backup', null, 404);
  assert.ok((await call('admin', 'GET', '/admin/sales-backup')).length > 1000);
  const last = (await call('keeper', 'GET', '/bills'))[0].bill_no;
  assert.ok((await call('admin', 'POST', '/admin/clear-sales', { confirm: 'DELETE' })).deleted > 0);
  assert.equal((await call('keeper', 'GET', '/bills')).length, 0);
  assert.equal((await call('keeper', 'GET', '/reports/sales?period=year')).summary.total, 0);
  assert.ok((await call('admin', 'POST', '/admin/clear-movements', { confirm: 'DELETE' })).deleted > 0);
  assert.equal((await call('admin', 'GET', '/stock/history?location=main')).length, 0);
  assert.equal(await qty('shop'), stock);
  const next = (await call('keeper', 'POST', '/bills', { payment_mode: 'Cash', items: [{ product_id: ids.shirt, qty: 1 }] })).id;
  const number = (await call('keeper', 'GET', `/bills/${next}`)).bill_no;
  assert.ok(number > last, `${number} should follow ${last}`); // numbers are never reused
});

test('sessions end 8 hours after signing in', async () => {
  const jwt = require('jsonwebtoken');
  const r = await call(null, 'POST', '/auth/login', { username: 'admin', password: 'Passw0rd!' });
  assert.ok(r.user.expires_in > 8 * 3600 - 10 && r.user.expires_in <= 8 * 3600);
  const p = jwt.decode(r.token);
  assert.equal(p.exp - p.at, 8 * 3600);
  // A token from the old 12-hour rule, issued 9 hours ago, is refused.
  const old = Math.floor(Date.now() / 1000) - 9 * 3600;
  tokens.stale = jwt.sign({ id: p.id, v: p.v, iat: old }, process.env.JWT_SECRET, { expiresIn: '12h' });
  await call('stale', 'GET', '/auth/me', undefined, 401);
});

test('only an admin can lock a user; a locked user is shut out until unlocked', async () => {
  await call('admin', 'POST', '/users', { name: 'Lock Me', username: 'lockme', password: 'Passw0rd!', role: 'owner' });
  const users = await call('admin', 'GET', '/users');
  const id = users.find((u) => u.username === 'lockme').id;
  const adminId = users.find((u) => u.username === 'admin').id;
  await login('lockme');
  await call('lockme', 'PUT', `/users/${id}/lock`, { lock_at: null }, 404);
  assert.ok(!('lock_at' in (await call('lockme', 'GET', '/users'))[0]), 'owner does not see lock dates');
  await call('admin', 'PUT', `/users/${adminId}/lock`, { lock_at: new Date().toISOString() }, 400);
  await call('admin', 'PUT', `/users/${id}/lock`, { lock_at: 'tomorrow' }, 400);

  await call('admin', 'PUT', `/users/${id}/lock`, { lock_at: new Date(Date.now() + 86400000).toISOString() });
  const me = await call('lockme', 'GET', '/auth/me');
  assert.ok(me.lock_in > 86000 && me.lock_in <= 86400);

  await call('admin', 'PUT', `/users/${id}/lock`, { lock_at: new Date(Date.now() + 1500).toISOString() });
  await call('lockme', 'GET', '/auth/me');
  await new Promise((r) => setTimeout(r, 1700));
  await call('lockme', 'GET', '/auth/me', undefined, 423);
  await call(null, 'POST', '/auth/login', { username: 'lockme', password: 'Passw0rd!' }, 423);
  await call(null, 'POST', '/auth/login', { username: 'lockme', password: 'wrong-password' }, 401);

  await call('admin', 'PUT', `/users/${id}/lock`, { lock_at: null });
  await login('lockme');
  await call('lockme', 'GET', '/auth/me');
});

test('sales report splits cash and digital payments', async () => {
  const r = await call('admin', 'GET', '/reports/sales?period=year');
  const p = r.payments;
  assert.equal(Math.round(p.digital * 100), Math.round((p.upi + p.card) * 100));
  assert.equal(Math.round((p.cash + p.digital - p.exchange) * 100), Math.round(r.summary.total * 100));
  const file = await call('admin', 'GET', '/reports/sales?period=year&format=xlsx');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(file);
  assert.equal(wb.getWorksheet('Payments').getRow(2).getCell(2).value, p.cash);
});

test('PIN login: set with password, change only with the old PIN, admin can set any PIN', async () => {
  await call('admin', 'POST', '/users', { name: 'Pin User', username: 'pinuser', password: 'Passw0rd!', role: 'owner' });
  const id = (await call('admin', 'GET', '/users')).find((u) => u.username === 'pinuser').id;
  const pinLogin = (pin, status) => call(null, 'POST', '/auth/login', { username: 'pinuser', pin }, status);
  await pinLogin('111111', 401); // no PIN yet
  await login('pinuser');
  await call('pinuser', 'POST', '/auth/pin', { pin: '123456', password: 'nope' }, 400);
  await call('pinuser', 'POST', '/auth/pin', { pin: '12345', password: 'Passw0rd!' }, 400);
  await call('pinuser', 'POST', '/auth/pin', { pin: '123456', password: 'Passw0rd!' });
  assert.ok((await pinLogin('123456')).user.has_pin);
  await call('pinuser', 'POST', '/auth/pin', { pin: '222222', password: 'Passw0rd!' }, 400); // password is not enough now
  await call('pinuser', 'POST', '/auth/pin/check', { old_pin: '123456' });
  await call('pinuser', 'POST', '/auth/pin', { pin: '222222', old_pin: '123456' });
  await pinLogin('123456', 401);
  await pinLogin('222222');
  await call('pinuser', 'PUT', `/users/${id}/pin`, { pin: '333333' }, 404);
  await call('admin', 'PUT', `/users/${id}/pin`, { pin: '333333' });
  await pinLogin('333333');
  await call('admin', 'PUT', `/users/${id}/pin`, { pin: null });
  await pinLogin('333333', 401);

  const adminId = (await call('admin', 'GET', '/users')).find((u) => u.role === 'admin').id;
  await call('admin', 'PUT', `/users/${adminId}/pin`, { pin: '123456' }, 400);
  await call('admin', 'POST', '/auth/pin', { pin: '123456', password: 'Passw0rd!' }, 403);
  await q("UPDATE users SET pin_hash=$1 WHERE id=$2", [await bcrypt.hash('123456', 10), adminId]);
  await call(null, 'POST', '/auth/login', { username: 'admin', pin: '123456' }, 401);
  await login('admin'); // clears the counted try
});

test('three wrong tries lock sign-in for five minutes, counted on the server', async () => {
  const attempt = (password, status, username = 'pinuser') => call(null, 'POST', '/auth/login', { username, password }, status);
  await q('DELETE FROM login_failures');
  await attempt('bad', 401);
  await attempt('bad', 401);
  await attempt('bad', 429);
  await attempt('Passw0rd!', 429); // right password, still locked
  await call(null, 'POST', '/auth/login', { username: 'pinuser', pin: '123456' }, 429);
  const [row] = await q("SELECT EXTRACT(EPOCH FROM locked_until - now()) AS s FROM login_failures WHERE username='pinuser'");
  assert.ok(Number(row.s) > 290 && Number(row.s) <= 300);
  await q("UPDATE login_failures SET locked_until = now() - interval '1 second'"); // five minutes later
  await attempt('Passw0rd!');
  // Guesses sent all at once get no more than three checks.
  const results = await Promise.all(Array.from({ length: 12 }, () => fetch(`${base}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'burst', password: 'x' }) })));
  assert.ok(results.filter((r) => r.status === 401).length <= 2);
  assert.ok(results.every((r) => r.status === 401 || r.status === 429));
});

test('there is only one admin', async () => {
  const users = await call('admin', 'GET', '/users');
  const admin = users.find((u) => u.role === 'admin');
  const other = users.find((u) => u.username === 'pinuser');
  await call('admin', 'POST', '/users', { name: 'Two', username: 'admin2', password: 'Passw0rd!', role: 'admin' }, 400);
  await call('admin', 'PUT', `/users/${other.id}`, { ...other, role: 'admin' }, 400);
  await call('admin', 'PUT', `/users/${admin.id}`, { ...admin, role: 'owner' }, 400);
  await assert.rejects(q("UPDATE users SET role='admin' WHERE id=$1", [other.id]), { code: '23505' });
  // A database that already has two admins keeps the main one; the other becomes an owner.
  await q('DROP INDEX users_one_admin');
  await q("UPDATE users SET role='admin' WHERE id=$1", [other.id]);
  await migrate();
  const after = await q("SELECT username FROM users WHERE role='admin' AND active");
  assert.deepEqual(after.map((a) => a.username), ['admin']);
  assert.equal((await q('SELECT role FROM users WHERE id=$1', [other.id]))[0].role, 'owner');
});

test('product photos: only storage and bosses upload, only real pictures, shown by version', async () => {
  const [p] = await call('admin', 'GET', '/products');
  const jpeg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')}`;
  await call('admin', 'PUT', `/products/${p.id}/photo`, { photo: 'data:image/svg+xml;base64,PHN2Zz4=' }, 400);
  await call('admin', 'PUT', `/products/${p.id}/photo`, { photo: `data:image/png;base64,${Buffer.from('<script>').toString('base64')}` }, 400);
  await call('admin', 'PUT', `/products/${p.id}/photo`, { photo: jpeg });
  const after = (await call('admin', 'GET', '/products')).find((x) => x.id === p.id);
  assert.ok(after.photo);
  const res = await fetch(`${base}/photos/${p.id}?v=${after.photo}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
  assert.equal((await fetch(`${base}/photos/999999999999`)).status, 404);
  assert.equal((await fetch(`${base}/photos/abc`)).status, 404);
  await call(null, 'PUT', `/products/${p.id}/photo`, { photo: null }, 401);
  await call('admin', 'PUT', `/products/${p.id}/photo`, { photo: null });
  assert.equal((await fetch(`${base}/photos/${p.id}`)).status, 404);
});

test('a removed user\'s username can be used again, also on a database from before this rule', async () => {
  const user = { name: 'Again', username: 'again', password: 'Passw0rd!', role: 'owner' };
  await call('admin', 'POST', '/users', user);
  await call('admin', 'POST', '/users', user, 409); // still in use
  const first = (await call('admin', 'GET', '/users')).find((u) => u.username === 'again').id;
  await call('admin', 'DELETE', `/users/${first}`);
  // Recreate the old table rule, then upgrade as a server start does.
  await q('DROP INDEX users_username');
  await q("UPDATE users SET username='again-old' WHERE id=$1", [first]);
  await q('ALTER TABLE users ADD CONSTRAINT users_username_key UNIQUE (username)');
  await q("UPDATE users SET username='again' WHERE id=$1", [first]);
  await migrate();
  await call('admin', 'POST', '/users', { ...user, password: 'NewPassw0rd!' });
  await call(null, 'POST', '/auth/login', { username: 'again', password: 'Passw0rd!' }, 401); // old password is dead
  const r = await call(null, 'POST', '/auth/login', { username: 'again', password: 'NewPassw0rd!' });
  assert.notEqual(r.user.id, first);
});

test('removing a shop needs empty stock and disables its users', async () => {
  await call('owner', 'DELETE', `/shops/${ids.shop}`, null, 409);
  await call('owner', 'DELETE', `/shops/${ids.other}`);
  await call('keeperb', 'GET', '/shops', null, 401);
});

test('cash counter: sales, refunds, added cash, expenses and day-end take carry forward', async () => {
  await q('DELETE FROM cash_entries');
  const start = await call('keeper', 'GET', '/cash');
  const have = start.balance;
  await call('keeper', 'POST', '/cash', { kind: 'add', amount: 1000, note: 'Change from bank' });
  await call('keeper', 'POST', '/cash', { kind: 'expense', amount: 50 }, 400); // must say what for
  await call('keeper', 'POST', '/cash', { kind: 'expense', amount: 50, note: 'Tea' });
  await call('keeper', 'POST', '/cash', { kind: 'take', amount: have + 951 }, 409);
  await call('keeper', 'POST', '/cash', { kind: 'take', amount: have + 950 - 200 });
  await call('keeper', 'POST', '/cash', { kind: 'kept', amount: 5 }, 400);
  await call('keeper', 'POST', '/cash', { kind: 'add', amount: -5 }, 400);
  await call('keeper', 'POST', '/cash', { kind: 'add', amount: 5, shop_id: ids.other }, 403);
  await call('store', 'GET', '/cash', null, 403);
  const day = await call('keeper', 'GET', '/cash');
  assert.deepEqual([day.balance, day.closing, day.expense], [200, 200, -50]);
  assert.equal(Math.round((day.opening + day.sale + day.cancel + day.refund + day.add + day.expense + day.take) * 100), 20000);

  const bill = await call('keeper', 'POST', '/bills', { payment_mode: 'Cash', items: [{ product_id: ids.shirt, qty: 1 }] });
  const total = (await call('keeper', 'GET', `/bills/${bill.id}`)).total;
  assert.equal((await call('keeper', 'GET', '/cash')).balance, 200 + total);
  await call('keeper', 'POST', `/bills/${bill.id}/cancel`, { reason: 'wrong' });
  assert.equal((await call('keeper', 'GET', '/cash')).balance, 200);
  await call('keeper', 'POST', '/bills', { payment_mode: 'UPI', items: [{ product_id: ids.shirt, qty: 1 }] });
  assert.equal((await call('keeper', 'GET', '/cash')).balance, 200);

  // Yesterday's closing is today's opening.
  await q(`UPDATE shops SET cash_since = now() - interval '10 days'`);
  await q(`UPDATE cash_entries SET created_at = created_at - interval '1 day'`);
  const next = await call('keeper', 'GET', '/cash');
  const prev = new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  assert.equal(next.opening, (await call('keeper', 'GET', `/cash?date=${prev}`)).closing);

  // Deleting sales leaves the money in the counter.
  await call('keeper', 'POST', '/bills', { payment_mode: 'Cash', items: [{ product_id: ids.shirt, qty: 1 }] });
  const before = (await call('keeper', 'GET', '/cash')).balance;
  await call('admin', 'POST', '/admin/clear-sales', { confirm: 'DELETE' });
  assert.equal((await call('keeper', 'GET', '/cash')).balance, before);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await call('keeper', 'GET', '/cash?format=xlsx'));
  assert.deepEqual(book.worksheets.map((w) => w.name), ['Days', 'Entries']);
  await call('keeper', 'POST', '/bills', { payment_mode: 'Cash', items: [{ product_id: ids.shirt, qty: 1 }] });
});

test('a combo is sold for one price and takes each product out of stock', async () => {
  assert.deepEqual(splitCombo(100000, [89900, 149900]).reduce((a, b) => a + b), 100000);
  assert.deepEqual(splitCombo(100, [100, 100, 100]), [34, 33, 33]);
  const cat = await call('admin', 'POST', '/categories', { name: 'Combo test' });
  const a = await call('admin', 'POST', '/products', { category_id: cat.id, name: 'Combo Shirt', price: 1000 });
  const b = await call('admin', 'POST', '/products', { category_id: cat.id, name: 'Combo Jeans', price: 2000 });
  for (const p of [a, b]) await call('admin', 'POST', '/stock/adjust', { location: 'shop', shop_id: ids.shop, product_id: p.id, delta: 10, note: 'test' });
  const left = async (id) => (await call('admin', 'GET', `/stock?location=shop&shop_id=${ids.shop}`)).find((r) => r.product_id === id).qty;
  const body = { name: 'Festive set', price: 2500, items: [{ product_id: a.id, qty: 2 }, { product_id: b.id, qty: 1 }] };
  await call('keeper', 'POST', '/combos', body, 403);
  await call('owner', 'POST', '/combos', { ...body, price: 4001 }, 400);
  await call('owner', 'POST', '/combos', { ...body, items: [{ product_id: a.id, qty: 1 }] }, 400);
  const combo = await call('owner', 'POST', '/combos', body);
  await call('owner', 'POST', '/combos', body, 409);
  assert.equal((await call('keeper', 'GET', '/combos'))[0].items.length, 2);

  const saved = await call('keeper', 'POST', '/bills', { payment_mode: 'UPI', combos: [{ combo_id: combo.id, qty: 2 }], items: [{ product_id: a.id, qty: 1 }] });
  assert.match(saved.bill_no, /^S/);
  assert.deepEqual([await left(a.id), await left(b.id)], [5, 8]);
  const bill = await call('keeper', 'GET', `/bills/${saved.id}`);
  assert.equal(bill.total, 6000);
  assert.deepEqual(bill.items.map((i) => [i.combo, i.qty, i.total]), [['', 1, 1000], ['Festive set', 4, 2500], ['Festive set', 2, 2500]]);
  assert.equal(bill.discount, 3000);
  await call('keeper', 'GET', `/bills/${saved.id}/pdf`);

  // Returning one piece of a combo gives back that piece's share.
  const piece = bill.items[2];
  await call('keeper', 'POST', `/bills/${saved.id}/returns`, { reason: 'size', refund_mode: 'UPI', items: [{ bill_item_id: piece.id, qty: 1 }] });
  assert.equal(await left(b.id), 9);
  assert.equal((await call('keeper', 'GET', `/bills/${saved.id}`)).returns[0].total, 1250);

  // Not enough of one item: nothing is saved or taken.
  await call('keeper', 'POST', '/bills', { payment_mode: 'UPI', combos: [{ combo_id: combo.id, qty: 3 }] }, 409);
  assert.deepEqual([await left(a.id), await left(b.id)], [5, 9]);

  // Removing a product removes the combos that need it.
  for (const p of [a, b]) await call('admin', 'POST', '/stock/adjust', { location: 'shop', shop_id: ids.shop, product_id: p.id, delta: -(await left(p.id)), note: 'test' });
  await call('admin', 'DELETE', `/products/${b.id}`);
  assert.deepEqual(await call('keeper', 'GET', '/combos'), []);
});

test('background work leaves the database alone: health check, SSL address, report timing', async () => {
  const { address } = require('../src/db');
  assert.equal(address('postgres://u:p@h/db?sslmode=require&channel_binding=require'), 'postgres://u:p@h/db?sslmode=verify-full&channel_binding=require');
  assert.equal(address('postgres://u@h/db'), 'postgres://u@h/db');
  assert.equal(address('postgres://u@h/db?uselibpqcompat=true&sslmode=require'), 'postgres://u@h/db?uselibpqcompat=true&sslmode=require');
  assert.equal(typeof (await call(null, 'GET', '/health')).up_minutes, 'number');
  app.locals.changed = false;
  await call('admin', 'GET', '/shops');
  assert.equal(app.locals.changed, false);
  await call('admin', 'PUT', '/my-email', { email: '' });
  assert.equal(app.locals.changed, true);
  const at = (s) => new Date(`${s}+05:30`);
  assert.equal(report.timeToCheck(null), true);
  assert.equal(report.timeToCheck(at('2026-12-15T09:00:00'), at('2026-12-15T20:00:00')), false);
  assert.equal(report.timeToCheck(at('2026-12-15T23:59:00'), at('2026-12-16T00:05:00')), true);
  assert.equal(report.timeToCheck(at('2026-12-01T09:00:00'), at('2026-12-01T09:30:00')), false);
  assert.equal(report.timeToCheck(at('2026-12-01T09:00:00'), at('2026-12-01T10:00:00')), true);
});

test('every list exports, with the same limits as the screens', async () => {
  const sheet = async (who, url) => { const b = new ExcelJS.Workbook(); await b.xlsx.load(await call(who, 'GET', url)); return b; };
  const text = (b) => JSON.stringify(b.worksheets.map((w) => w.getSheetValues()));
  for (const url of ['/export/products', `/export/movements?location=shop&shop_id=${ids.shop}`, '/export/requests', '/export/bills', '/export/employees', '/export/users', '/export/shops', '/export/logs']) {
    await sheet('admin', url);
  }
  assert.ok(!text(await sheet('owner', '/export/users')).includes('Secret Admin'));
  assert.ok(!text(await sheet('owner', `/export/movements?location=main`)).includes('Secret Admin'));
  await call('owner', 'GET', '/export/logs', null, 404);
  await call('keeper', 'GET', '/export/users', null, 403);
  await call('keeper', 'GET', `/export/bills?shop_id=${ids.other}`, null, 403);
  await call('store', 'GET', '/export/employees', null, 403);
  await call('keeper', 'GET', '/export/period?month=2026-11', null, 403);
  await call('owner', 'GET', '/export/period?month=2026-13', null, 400);
  const month = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);
  for (const url of [`/export/period?month=${month}`, `/export/period?year=${month.slice(0, 4)}`, '/export/period?fy=2026']) {
    const all = await sheet('owner', url);
    assert.ok(all.getWorksheet('Bills') && all.getWorksheet('Cash counter') && all.getWorksheet('Salary paid'));
    assert.ok(!text(all).includes('Secret Admin'), 'owner must not see the admin name');
  }
});

test('month and year files are emailed to owners once, and retried after a failure', async () => {
  assert.deepEqual(report.ended('2027-01-01'), [{ month: '2026-12' }, { year: '2026' }]);
  assert.equal(report.period({ month: '2027-02' }).to, '2027-02-28');
  await q('DELETE FROM report_mail');
  await q(`UPDATE users SET email='' `);
  await q(`UPDATE users SET email='boss@example.com' WHERE username='owner'`);
  await q(`UPDATE users SET email='admin@example.com' WHERE username='admin'`);
  const [y, m] = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).split('-').map(Number);
  const nextMonth = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10); // pretend this month has ended
  const mails = [];
  const collect = async (mail) => mails.push(mail);
  assert.equal(await report.sendDue(async () => { throw new Error('down'); }, nextMonth), 0);
  assert.equal(await report.sendDue(collect, nextMonth), 0, 'waits an hour before trying again');
  await q(`UPDATE report_mail SET tried_at = now() - interval '2 hours'`);
  const sent = await report.sendDue(collect, nextMonth);
  assert.ok(sent >= 1);
  assert.ok(mails.every((x) => x.to === 'boss@example.com' && x.attachments[0].name.endsWith('.xlsx') && x.attachments[0].content.length > 1000));
  assert.equal(await report.sendDue(collect, nextMonth), 0);
  assert.equal(await report.sendDue(collect, '2020-05-01'), 0, 'nothing is sent for a time without data');
});

test('with one shop the main storage becomes the shop storage; with two it works as before', async () => {
  await call('admin', 'POST', '/shops', { name: 'Shop D' });
  const gone = (await call('admin', 'GET', '/shops')).filter((s) => s.id !== ids.shop);
  await call('admin', 'POST', '/stock/receive', { product_id: ids.shirt, qty: 40 });
  const [main, store] = [await qty('main'), await qty('storage')];
  for (const s of gone) {
    await q('UPDATE stock SET qty=0 WHERE shop_id=$1', [s.id]);
    await call('admin', 'DELETE', `/shops/${s.id}`);
  }
  assert.deepEqual([await qty('main'), await qty('storage')], [0, main + store]);
  const me = await call('central', 'GET', '/auth/me');
  assert.deepEqual([me.role, me.shop_id, me.storekeeper], ['shop_storage', ids.shop, true]);
  for (const who of ['central', 'store']) await call(who, 'POST', '/stock/receive', { product_id: ids.shirt, qty: 5 });
  assert.equal(await qty('storage'), main + store + 10);
  const floor = await qty('shop');
  await call('central', 'POST', '/stock/transfer', { to: 'shop', product_id: ids.shirt, qty: 3 });
  assert.equal(await qty('shop'), floor + 3);
  await call('central', 'GET', '/requests');
  await call('central', 'GET', '/alerts');
  await call('central', 'GET', '/dashboard');
  await call('central', 'GET', '/cash', null, 403);
  await call('admin', 'POST', '/stock/adjust', { location: 'main', product_id: ids.shirt, delta: 1, note: 'x' }, 409);
  assert.equal(await tx((c) => foldMain(c)), 0);

  ids.third = (await call('admin', 'POST', '/shops', { name: 'Shop C' })).id;
  assert.equal((await call('central', 'GET', '/auth/me')).role, 'main_storage');
  await call('store', 'POST', '/stock/receive', { product_id: ids.shirt, qty: 1 }, 403);
  await call('central', 'POST', '/stock/receive', { product_id: ids.shirt, qty: 7 });
  assert.equal(await qty('main'), 7);
});

test('kill switch: only the admin, with password and confirmation, empties everything but the admin', async () => {
  await call('admin', 'POST', '/users', { name: 'Gone', username: 'goner', password: 'Passw0rd!', role: 'owner' });
  await login('goner');
  const before = await call('admin', 'POST', '/shops', { name: 'To be deleted' });
  const body = { password: 'Passw0rd!', confirm: 'DELETE ALL' };
  await call('goner', 'POST', '/admin/factory-reset', body, 404);
  await call('admin', 'POST', '/admin/factory-reset', { password: 'Passw0rd!' }, 400);
  await call('admin', 'POST', '/admin/factory-reset', { ...body, password: 'wrong' }, 400);
  assert.ok((await q('SELECT count(*)::int AS n FROM bills'))[0].n > 0);
  await q('CREATE TABLE IF NOT EXISTS not_ours (x int); INSERT INTO not_ours VALUES (1)');
  await call('admin', 'POST', '/admin/factory-reset', body);

  const tables = await q(`SELECT tablename FROM pg_tables WHERE schemaname=current_schema() AND tablename NOT IN ('users','not_ours')`);
  for (const { tablename } of tables) assert.equal((await q(`SELECT count(*)::int AS n FROM ${tablename}`))[0].n, 0, tablename);
  assert.deepEqual((await q('SELECT username, role FROM users')), [{ username: 'admin', role: 'admin' }]);
  assert.equal((await q('SELECT x FROM not_ours')).length, 1);
  await q('DROP TABLE not_ours');
  await call('goner', 'GET', '/auth/me', undefined, 401);
  await call('admin', 'GET', '/auth/me');
  await login('admin');
  const shop = await call('admin', 'POST', '/shops', { name: 'Fresh start' });
  assert.ok(shop.id > before.id, 'shop numbers are not reused');
});
