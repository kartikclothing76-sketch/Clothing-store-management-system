// Employees, leave and salary. Shop keepers are limited to their own shop.
const express = require('express');
const multer = require('multer');
const ExcelJS = require('exceljs');
const { q, one, tx } = require('../db');
const { allow } = require('../auth');
const { fail, text, int, money, date, today, shopScope, log, sendExcel } = require('../util');
const { slip, monthBounds } = require('../salary');

const router = express.Router();
const staff = allow('shopkeeper');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });

function fields(b) {
  const phone = text(b.phone, 'Phone', { required: false, max: 15 });
  if (phone && !/^\+?\d{10,13}$/.test(phone)) fail('Phone must be 10 to 13 digits');
  return {
    code: text(b.code, 'Employee code', { max: 20 }), name: text(b.name, 'Name', { max: 80 }), phone,
    designation: text(b.designation, 'Designation', { required: false, max: 60 }),
    salary: money(b.salary, 'Monthly salary'),
    paid_leaves: int(b.paid_leaves === '' || b.paid_leaves == null ? 2 : b.paid_leaves, 'Paid leaves per month', { min: 0, max: 31 }),
    join_date: date(b.join_date, 'Joining date'),
    basic: b.basic === '' || b.basic == null ? null : money(b.basic, 'Basic + DA'),
    pf: yesNo(b.pf, 'PF', false), eps: yesNo(b.eps, 'Pension (EPS)', true), esi: yesNo(b.esi, 'ESI', false),
  };
}
function yesNo(v, label, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  const s = String(v).trim().toLowerCase();
  if (['true', 'yes', 'y', '1'].includes(s)) return true;
  if (['false', 'no', 'n', '0'].includes(s)) return false;
  return fail(`${label} must be Yes or No`);
}
const checkBasic = (e) => { if (e.basic !== null && e.basic > e.salary) fail('Basic + DA cannot be more than the monthly salary'); return e; };
const insert = (c, shopId, e) => q(
  `INSERT INTO employees (shop_id, code, name, phone, designation, salary, paid_leaves, join_date, basic, pf, eps, esi)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
  [shopId, e.code, e.name, e.phone, e.designation, e.salary, e.paid_leaves, e.join_date, e.basic, e.pf, e.eps, e.esi], c);

async function employee(req, id, client) {
  const e = await one('SELECT e.*, s.name AS shop_name FROM employees e JOIN shops s ON s.id=e.shop_id WHERE e.id=$1 FOR UPDATE OF e',
    [int(id, 'Employee')], client);
  if (!e) fail('Employee not found', 404);
  shopScope(req.user, e.shop_id);
  return e;
}

router.get('/employees', staff, async (req, res) => {
  const shopId = shopScope(req.user, req.query.shop_id, { required: false });
  res.json(await q(`SELECT e.*, s.name AS shop_name FROM employees e JOIN shops s ON s.id=e.shop_id
    WHERE s.active AND ($1::int IS NULL OR e.shop_id=$1) ORDER BY (e.left_date IS NOT NULL), e.name`, [shopId]));
});
router.post('/employees', staff, async (req, res) => {
  const shopId = shopScope(req.user, req.body.shop_id);
  if (!(await one('SELECT 1 FROM shops WHERE id=$1 AND active', [shopId]))) fail('Shop not found', 404);
  const e = checkBasic(fields(req.body));
  await insert(undefined, shopId, e);
  await log(req, 'employee.add', `${e.code} ${e.name}`);
  res.status(201).json({ ok: true });
});
router.put('/employees/:id', staff, async (req, res) => {
  const current = await employee(req, req.params.id);
  const e = checkBasic(fields({ basic: current.basic, pf: current.pf, eps: current.eps, esi: current.esi, ...req.body }));
  await q(`UPDATE employees SET code=$1, name=$2, phone=$3, designation=$4, salary=$5, paid_leaves=$6, join_date=$7,
      basic=$9, pf=$10, eps=$11, esi=$12 WHERE id=$8`,
    [e.code, e.name, e.phone, e.designation, e.salary, e.paid_leaves, e.join_date, current.id, e.basic, e.pf, e.eps, e.esi]);
  await log(req, 'employee.edit', `${e.code} ${e.name}`);
  res.json({ ok: true });
});
// Marks the employee as left; salary history is kept.
router.delete('/employees/:id', staff, async (req, res) => {
  const e = await employee(req, req.params.id);
  const left = date(req.query.date || today(), 'Last working day');
  if (left < e.join_date) fail('Last working day is before the joining date');
  await q('UPDATE employees SET left_date=$1 WHERE id=$2', [left, e.id]);
  await log(req, 'employee.left', `${e.code} ${e.name} on ${left}`);
  res.json({ ok: true });
});

// ---- Bulk upload ----
const HEADERS = ['Code', 'Name', 'Phone', 'Designation', 'Monthly Salary', 'Paid Leaves Per Month', 'Joining Date (YYYY-MM-DD)',
  'Basic + DA (optional)', 'PF (Yes/No)', 'Pension EPS (Yes/No)', 'ESI (Yes/No)'];
const KEYS = ['code', 'name', 'phone', 'designation', 'salary', 'paid_leaves', 'join_date', 'basic', 'pf', 'eps', 'esi'];
const REQUIRED_COLUMNS = 7; // files made from the earlier template still upload

router.get('/employees-template', staff, async (req, res) => {
  await sendExcel(res, 'employee-template.xlsx', HEADERS.map((h, i) => [h, KEYS[i], 26]),
    [{ code: 'E001', name: 'Sample Name (delete this row)', phone: '9876543210', designation: 'Sales', salary: 15000, paid_leaves: 2, join_date: '2026-04-01', basic: '', pf: 'Yes', eps: 'Yes', esi: 'Yes' }]);
});

const cellValue = (v) => {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return v.result ?? v.text ?? (v.richText || []).map((t) => t.text).join('');
  return String(v).trim();
};

// All rows are imported, or none: any error is reported with its row number.
router.post('/employees-bulk', staff, upload.single('file'), async (req, res) => {
  const shopId = shopScope(req.user, req.body.shop_id);
  if (!(await one('SELECT 1 FROM shops WHERE id=$1 AND active', [shopId]))) fail('Shop not found', 404);
  if (!req.file) fail('Choose an .xlsx file');
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(req.file.buffer); } catch { fail('This is not a valid .xlsx file'); }
  const ws = wb.worksheets[0];
  if (!ws || HEADERS.some((h, i) => {
    const found = String(cellValue(ws.getRow(1).getCell(i + 1).value));
    return found !== h && (i < REQUIRED_COLUMNS || found !== '');
  })) fail('Columns do not match the template');
  if (ws.rowCount > 1001) fail('Upload at most 1000 employees at a time');

  const existing = new Set((await q('SELECT lower(code) AS code FROM employees WHERE shop_id=$1', [shopId])).map((r) => r.code));
  const rows = [], errors = [];
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const raw = Object.fromEntries(KEYS.map((k, i) => [k, cellValue(row.getCell(i + 1).value)]));
    if (Object.values(raw).every((v) => v === '')) return;
    try {
      const e = checkBasic(fields(raw));
      if (existing.has(e.code.toLowerCase())) fail(`Code ${e.code} already exists`);
      existing.add(e.code.toLowerCase());
      rows.push(e);
    } catch (err) { errors.push(`Row ${n}: ${err.message}`); }
  });
  if (errors.length) fail('Nothing was imported. Fix these rows and upload again.', 400, errors);
  if (!rows.length) fail('The file has no employee rows');
  await tx(async (c) => {
    for (const e of rows) await insert(c, shopId, e);
    await log(req, 'employee.bulk', `${rows.length} added to shop ${shopId}`, req.user.id, c);
  });
  res.status(201).json({ added: rows.length });
});

// ---- Leave ----
router.get('/employees/:id/leaves', staff, async (req, res) => {
  const e = await employee(req, req.params.id);
  res.json(await q('SELECT id, from_date, to_date, half_day, reason FROM leaves WHERE employee_id=$1 ORDER BY from_date DESC', [e.id]));
});
async function assertUnpaid(c, employeeId, from, to) {
  const paid = await one('SELECT month FROM salary_payments WHERE employee_id=$1 AND month BETWEEN $2 AND $3 LIMIT 1',
    [employeeId, from.slice(0, 7), to.slice(0, 7)], c);
  if (paid) fail(`Salary for ${paid.month} is already paid, so its leave cannot change`, 409);
}
router.post('/employees/:id/leaves', staff, async (req, res) => {
  const from = date(req.body.from_date, 'From date');
  const to = date(req.body.to_date, 'To date');
  if (to < from) fail('"To" date is before "From" date');
  if (Date.parse(to) - Date.parse(from) > 366 * 86400000) fail('A leave entry cannot exceed one year');
  const reason = text(req.body.reason, 'Reason', { required: false });
  const half = yesNo(req.body.half_day, 'Half day', false);
  if (half && from !== to) fail('A half day must start and end on the same date');
  await tx(async (c) => {
    const e = await employee(req, req.params.id, c);
    if (from < e.join_date || (e.left_date && to > e.left_date)) fail('Leave is outside the employment period');
    if (await one('SELECT 1 FROM leaves WHERE employee_id=$1 AND from_date<=$3 AND to_date>=$2', [e.id, from, to], c)) fail('Leave already recorded for some of these dates', 409);
    await assertUnpaid(c, e.id, from, to);
    await q('INSERT INTO leaves (employee_id, from_date, to_date, reason, created_by, half_day) VALUES ($1,$2,$3,$4,$5,$6)', [e.id, from, to, reason, req.user.id, half], c);
    await log(req, 'leave.add', `${e.code} ${from} to ${to}`, req.user.id, c);
  });
  res.status(201).json({ ok: true });
});
router.delete('/leaves/:id', staff, async (req, res) => {
  await tx(async (c) => {
    const l = await one('SELECT * FROM leaves WHERE id=$1', [int(req.params.id, 'Leave')], c);
    if (!l) fail('Leave not found', 404);
    const e = await employee(req, l.employee_id, c);
    await assertUnpaid(c, e.id, l.from_date, l.to_date);
    await q('DELETE FROM leaves WHERE id=$1', [l.id], c);
    await log(req, 'leave.remove', `${e.code} ${l.from_date} to ${l.to_date}`, req.user.id, c);
  });
  res.json({ ok: true });
});

// ---- Salary ----
const monthParam = (v) => {
  const m = String(v || today().slice(0, 7));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) fail('Month must look like 2026-11');
  return m;
};
async function slipFor(e, month, client) {
  const paid = await one('SELECT slip, paid_at FROM salary_payments WHERE employee_id=$1 AND month=$2', [e.id, month], client);
  const base = { employee_id: e.id, code: e.code, name: e.name, designation: e.designation, shop_name: e.shop_name };
  // Months paid before PF/ESI existed have no such figures.
  const none = { pf_employee: 0, pf_employer: 0, eps_employer: 0, edli: 0, pf_admin: 0, esi_employee: 0, esi_employer: 0 };
  if (paid) return { ...base, ...none, employer_cost: paid.slip.net, ...paid.slip, paid_at: paid.paid_at };
  const { first, last } = monthBounds(month);
  const leaves = await q('SELECT from_date, to_date, half_day FROM leaves WHERE employee_id=$1 AND from_date<=$3 AND to_date>=$2', [e.id, first, last], client);
  return { ...base, ...slip(e, leaves, month), paid_at: null };
}

router.get('/salary', staff, async (req, res) => {
  const month = monthParam(req.query.month);
  const shopId = shopScope(req.user, req.query.shop_id, { required: false });
  const { first, last } = monthBounds(month);
  const list = await q(`SELECT e.*, s.name AS shop_name FROM employees e JOIN shops s ON s.id=e.shop_id
    WHERE ($1::int IS NULL OR e.shop_id=$1) AND e.join_date<=$3 AND (e.left_date IS NULL OR e.left_date>=$2) ORDER BY s.name, e.name`,
    [shopId, first, last]);
  const rows = [];
  for (const e of list) rows.push(await slipFor(e, month));
  if (req.query.format === 'xlsx') {
    return sendExcel(res, `salary-${month}.xlsx`,
      [['Shop', 'shop_name'], ['Code', 'code', 10], ['Name', 'name', 24], ['Monthly salary', 'monthly_salary'], ['Days employed', 'employed_days'],
        ['Leave days', 'leave_days', 12], ['Unpaid days', 'unpaid_days', 12], ['Leave deduction', 'deduction', 16], ['PF (employee)', 'pf_employee', 14], ['ESI (employee)', 'esi_employee', 14], ['Net salary', 'net', 14],
        ['PF to EPF (employer)', 'pf_employer', 20], ['Pension EPS (employer)', 'eps_employer', 22], ['EDLI', 'edli', 10], ['PF admin', 'pf_admin', 10],
        ['ESI (employer)', 'esi_employer', 14], ['Employer cost', 'employer_cost', 15], ['Status', 'status', 10]],
      rows.map((r) => ({ ...r, status: r.paid_at ? 'Paid' : 'Due' })));
  }
  res.json(rows);
});
router.get('/salary/:id', staff, async (req, res) => {
  const e = await employee(req, req.params.id);
  const month = monthParam(req.query.month);
  const { first, last } = monthBounds(month);
  res.json({
    ...(await slipFor(e, month)),
    leaves: await q('SELECT from_date, to_date, half_day, reason FROM leaves WHERE employee_id=$1 AND from_date<=$3 AND to_date>=$2 ORDER BY from_date', [e.id, first, last]),
  });
});
router.post('/salary/:id/pay', staff, async (req, res) => {
  const month = monthParam(req.body.month);
  if (month > today().slice(0, 7)) fail('You cannot pay a future month');
  await tx(async (c) => {
    const e = await employee(req, req.params.id, c);
    const s = await slipFor(e, month, c);
    if (s.paid_at) fail('Already marked as paid', 409);
    if (!s.employed_days) fail('This employee did not work in that month');
    const { employee_id, code, name, designation, shop_name, paid_at, ...snapshot } = s;
    await q('INSERT INTO salary_payments (employee_id, month, slip, paid_by) VALUES ($1,$2,$3,$4)', [e.id, month, snapshot, req.user.id], c);
    await log(req, 'salary.paid', `${e.code} ${month} ${s.net}`, req.user.id, c);
  });
  res.json({ ok: true });
});

module.exports = router;
