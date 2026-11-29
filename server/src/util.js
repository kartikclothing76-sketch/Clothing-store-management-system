const { q } = require('./db');

class HttpError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}
const fail = (message, status = 400, details) => { throw new HttpError(status, message, details); };

const text = (v, label, { required = true, max = 200 } = {}) => {
  const s = String(v ?? '').trim();
  if (required && !s) fail(`${label} is required`);
  if (s.length > max) fail(`${label} is too long`);
  return s;
};
const int = (v, label, { min = 1, max = 1000000 } = {}) => {
  const n = Number(v);
  if (v === '' || v === null || !Number.isInteger(n) || n < min || n > max) fail(`${label} must be a whole number from ${min} to ${max}`);
  return n;
};
const money = (v, label, { min = 0 } = {}) => {
  const n = Number(v);
  if (v === '' || v === null || !Number.isFinite(n) || n < min || n > 99999999) fail(`${label} is not a valid amount`);
  return Math.round(n * 100) / 100;
};
const date = (v, label) => {
  const s = String(v ?? '');
  const d = new Date(`${s}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(+d) || d.toISOString().slice(0, 10) !== s) fail(`${label} must be a date (YYYY-MM-DD)`);
  return s;
};
const email = (v) => {
  const s = text(v, 'Email', { required: false, max: 120 });
  if (s && !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(s)) fail('Enter a valid email address');
  return s;
};
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

const isBoss = (u) => u.role === 'admin' || u.role === 'owner';

/** Shop a request may act on. Shop-bound users are always pinned to their own shop. */
function shopScope(user, requested, { required = true } = {}) {
  if (user.role === 'shopkeeper' || user.role === 'shop_storage') {
    if (requested && Number(requested) !== user.shop_id) fail('You can only access your own shop', 403);
    return user.shop_id;
  }
  if (!requested) { if (required) fail('Select a shop'); return null; }
  return int(requested, 'Shop');
}

/** SQL expression for a user's name that hides admins from everyone who is not an admin. */
const actorName = (viewer, alias = 'u') =>
  viewer.role === 'admin' ? `${alias}.name` : `CASE WHEN ${alias}.role='admin' THEN 'System' ELSE ${alias}.name END`;

const log = (req, action, detail = '', userId = req.user?.id ?? null, client) =>
  q('INSERT INTO logs (user_id, action, detail, ip) VALUES ($1,$2,$3,$4)', [userId, action, detail, req.ip || ''], client);

/** Send rows as an .xlsx download. columns: [[header, key, width]] */
async function sendExcel(res, filename, columns, rows, extra) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Report');
  ws.columns = columns.map(([header, key, width]) => ({ header, key, width: width || 18 }));
  ws.getRow(1).font = { bold: true };
  rows.forEach((r) => ws.addRow(r));
  if (extra) {
    const second = wb.addWorksheet(extra.name);
    second.columns = extra.columns.map(([header, key, width]) => ({ header, key, width: width || 24 }));
    second.getRow(1).font = { bold: true };
    extra.rows.forEach((r) => second.addRow(r));
  }
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  await wb.xlsx.write(res);
  res.end();
}

module.exports = { HttpError, fail, text, int, money, date, email, today, isBoss, shopScope, actorName, log, sendExcel };
