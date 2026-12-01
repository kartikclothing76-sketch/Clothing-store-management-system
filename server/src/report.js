// All the data of one month or year in one Excel file, and the email that sends it to the owner.
const { q, one } = require('./db');
const { actorName, today, fail } = require('./util');
const { toBuffer, when } = require('./workbook');
const { KINDS, byDay } = require('./routes/cash');
const mailer = require('./mailer');

const pad = (n) => String(n).padStart(2, '0');
const lastDay = (y, m) => `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;

/** { month: '2026-11' } | { year: '2026' } | { fy: '2026' } (April 2026 to March 2027) */
function period({ month, year, fy }) {
  let m;
  if (month && (m = /^(20\d\d)-(0[1-9]|1[0-2])$/.exec(month))) {
    return { key: `month:${month}`, name: month, from: `${month}-01`, to: lastDay(+m[1], +m[2]) };
  }
  if (year && /^20\d\d$/.test(year)) return { key: `year:${year}`, name: `year-${year}`, from: `${year}-01-01`, to: `${year}-12-31` };
  if (fy && /^20\d\d$/.test(fy)) return { key: `fy:${fy}`, name: `FY${fy}-${String(+fy + 1).slice(2)}`, from: `${fy}-04-01`, to: `${+fy + 1}-03-31` };
  return fail('Choose a month or a year');
}

/** The month and the year that have just ended. */
function ended(now = today()) {
  const [y, m] = now.split('-').map(Number);
  return [{ month: m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}` }, { year: String(y - 1) }];
}

const inRange = (col) => `${col} >= $1::date AND ${col} < $2::date + 1`;

const hasData = async ({ from, to }) => (await one(`SELECT (
  EXISTS (SELECT 1 FROM bills WHERE ${inRange('created_at')}) OR EXISTS (SELECT 1 FROM returns WHERE ${inRange('created_at')})
  OR EXISTS (SELECT 1 FROM movements WHERE ${inRange('created_at')}) OR EXISTS (SELECT 1 FROM cash_entries WHERE ${inRange('created_at')})
  OR EXISTS (SELECT 1 FROM salary_payments WHERE month BETWEEN to_char($1::date,'YYYY-MM') AND to_char($2::date,'YYYY-MM'))) AS yes`, [from, to])).yes;

const col = (list) => list.map((c) => c.split('|')).map(([header, key, width]) => [header, key, Number(width) || 16]);

/** Logs and accounts are left out on purpose: an owner must not learn who the admin is. */
async function sheets({ from, to }, viewer) {
  const span = [from, to];
  const by = actorName(viewer);
  const dated = (rows) => rows.map((r) => ({ ...r, at: when(r.created_at) }));
  const bills = await q(`SELECT b.*, ${by} AS user_name FROM bills b JOIN users u ON u.id=b.created_by WHERE ${inRange('b.created_at')} ORDER BY b.id`, span);
  const items = await q(`SELECT b.bill_no, b.shop_name, b.created_at, b.status, i.* FROM bill_items i JOIN bills b ON b.id=i.bill_id WHERE ${inRange('b.created_at')} ORDER BY i.id`, span);
  const returns = await q(`SELECT r.*, b.bill_no, b.shop_name, ${by} AS user_name FROM returns r JOIN bills b ON b.id=r.bill_id JOIN users u ON u.id=r.created_by
    WHERE ${inRange('r.created_at')} ORDER BY r.id`, span);

  const cash = [];
  const entries = [];
  for (const shop of await q('SELECT id, name, cash_since FROM shops ORDER BY name')) {
    const { n: opening } = await one(`SELECT COALESCE(SUM(amount),0) AS n FROM cash_lines WHERE shop_id=$1 AND created_at>=$2 AND created_at<$3::date`, [shop.id, shop.cash_since, from]);
    const rows = await q(`SELECT l.created_at, l.kind, l.amount, l.note, ${by} AS user_name FROM cash_lines l LEFT JOIN users u ON u.id=l.user_id
      WHERE l.shop_id=$1 AND l.created_at>=$2 AND l.created_at>=$3::date AND l.created_at<$4::date+1 ORDER BY l.created_at`, [shop.id, shop.cash_since, from, to]);
    cash.push(...byDay(opening, rows).map((d) => ({ shop: shop.name, ...d })));
    entries.push(...rows.map((r) => ({ ...r, shop: shop.name, type: KINDS[r.kind], at: when(r.created_at) })));
  }

  const place = (loc, shop) => `CASE ${loc} WHEN 'main' THEN 'Main storage' WHEN 'storage' THEN ${shop}.name || ' storage' WHEN 'shop' THEN ${shop}.name || ' floor' ELSE '' END`;
  const movements = await q(`SELECT m.created_at, m.kind, m.qty, m.note, p.name || ' ' || p.size AS item, ${by} AS user_name,
      ${place('m.from_location', 'f')} AS source, ${place('m.to_location', 't')} AS dest
    FROM movements m JOIN products p ON p.id=m.product_id JOIN users u ON u.id=m.user_id
    LEFT JOIN shops f ON f.id=m.from_shop LEFT JOIN shops t ON t.id=m.to_shop WHERE ${inRange('m.created_at')} ORDER BY m.id`, span);
  const requests = await q(`SELECT r.*, p.name || ' ' || p.size AS item, s.name AS shop, ${by} AS user_name FROM requests r
    JOIN products p ON p.id=r.product_id JOIN shops s ON s.id=r.shop_id JOIN users u ON u.id=r.created_by WHERE ${inRange('r.created_at')} ORDER BY r.id`, span);
  const salary = await q(`SELECT sp.month, sp.slip, sp.paid_at, e.code, e.name, s.name AS shop FROM salary_payments sp JOIN employees e ON e.id=sp.employee_id
    JOIN shops s ON s.id=e.shop_id WHERE sp.month BETWEEN to_char($1::date,'YYYY-MM') AND to_char($2::date,'YYYY-MM') ORDER BY sp.month, s.name, e.name`, span);
  const leaves = await q(`SELECT l.from_date, l.to_date, l.half_day, l.reason, e.code, e.name, s.name AS shop FROM leaves l JOIN employees e ON e.id=l.employee_id
    JOIN shops s ON s.id=e.shop_id WHERE l.from_date<=$2 AND l.to_date>=$1 ORDER BY l.from_date`, span);
  const employees = await q(`SELECT e.*, s.name AS shop FROM employees e JOIN shops s ON s.id=e.shop_id ORDER BY s.name, e.name`);
  const stock = await q(`SELECT p.name, p.size, c.name AS category, p.price, st.qty, ${place('st.location', 's')} AS place
    FROM stock st JOIN products p ON p.id=st.product_id JOIN categories c ON c.id=p.category_id LEFT JOIN shops s ON s.id=st.shop_id
    WHERE st.qty>0 AND (st.shop_id=0 OR s.active) ORDER BY place, c.name, p.name, p.size`);

  const money = ['Discount|discount', 'Taxable|taxable', 'CGST|cgst', 'SGST|sgst', 'IGST|igst', 'Total|total'];
  return [
    { name: 'Bills', columns: col(['Bill no|bill_no|20', 'Date|at|22', 'Shop|shop_name', 'Customer|customer_name', 'Phone|customer_phone', 'Payment|payment_mode|10', 'Status|status|10', ...money, 'By|user_name']), rows: dated(bills) },
    { name: 'Bill items', columns: col(['Bill no|bill_no|20', 'Date|at|22', 'Shop|shop_name', 'Status|status|10', 'Item|name|24', 'Combo|combo|20', 'Category|category', 'HSN|hsn|8', 'Qty|qty|6', 'MRP|price', 'GST %|gst_rate|7', ...money]), rows: dated(items) },
    { name: 'Credit notes', columns: col(['Credit note|credit_no|20', 'Date|at|22', 'Against bill|bill_no|20', 'Shop|shop_name', 'Refund by|refund_mode', 'Reason|reason|30', ...money, 'By|user_name']), rows: dated(returns) },
    { name: 'Cash counter', columns: col(['Shop|shop', 'Date|date|12', 'Opening|opening', 'Cash sales|sale', 'Cancelled bills|cancel', 'Refunds|refund', 'Added|add', 'Expenses|expense', 'Taken out|take', 'From deleted bills|kept', 'Closing|closing']), rows: cash },
    { name: 'Cash entries', columns: col(['Shop|shop', 'Date|at|22', 'Type|type|22', 'Amount|amount', 'Details|note|40', 'By|user_name']), rows: entries },
    { name: 'Stock movements', columns: col(['Date|at|22', 'Item|item|24', 'Type|kind', 'Qty|qty|6', 'From|source|22', 'To|dest|22', 'Note|note|30', 'By|user_name']), rows: dated(movements) },
    { name: 'Stock requests', columns: col(['Date|at|22', 'Shop|shop', 'Item|item|24', 'Asked|qty|8', 'Sent|sent_qty|8', 'Status|status|10', 'By|user_name']), rows: dated(requests) },
    { name: 'Salary paid', columns: col(['Month|month|10', 'Shop|shop', 'Code|code|10', 'Name|name|24', 'Net salary|net', 'Leave days|leave_days', 'PF|pf_employee', 'ESI|esi_employee', 'Paid on|at|22']),
      rows: salary.map((r) => ({ ...r.slip, month: r.month, shop: r.shop, code: r.code, name: r.name, at: when(r.paid_at) })) },
    { name: 'Leave', columns: col(['Shop|shop', 'Code|code|10', 'Name|name|24', 'From|from_date|12', 'To|to_date|12', 'Half day|half|10', 'Reason|reason|30']), rows: leaves.map((r) => ({ ...r, half: r.half_day ? 'Yes' : '' })) },
    { name: 'Employees (now)', columns: col(['Shop|shop', 'Code|code|10', 'Name|name|24', 'Phone|phone', 'Designation|designation', 'Salary|salary', 'Joined|join_date|12', 'Left|left_date|12']), rows: employees },
    { name: 'Stock (now)', columns: col(['Place|place|26', 'Category|category', 'Product|name|24', 'Size|size|8', 'Qty|qty|8', 'MRP|price']), rows: stock },
  ];
}

const file = async (p, viewer) => ({ name: `fashionstore-${p.name}.xlsx`, content: await toBuffer(await sheets(p, viewer)) });

/** Owners get the files; the admin only when no owner has an email address. Locked users get nothing. */
async function recipients() {
  const people = await q(`SELECT email, role FROM users WHERE active AND email<>'' AND role IN ('owner','admin') AND (role='admin' OR lock_at IS NULL OR lock_at>now())`);
  const owners = people.filter((u) => u.role === 'owner');
  return owners.length ? owners : people;
}

const mail = async (p, user, deliver) => deliver({
  to: user.email,
  subject: `FashionStore data: ${p.from} to ${p.to}`,
  text: `Attached is the shop data from ${p.from} to ${p.to} as an Excel file.\nKeep it safe: it has customer and salary details.\n`,
  attachments: [await file(p, { role: user.role })],
});

/** Email the month and year that ended, once each. A failure is tried again an hour later. */
async function sendDue(deliver = mailer.send, now = today()) {
  const to = await recipients();
  if (!to.length) return 0;
  let sent = 0;
  for (const p of ended(now).map(period)) {
    if (!(await hasData(p))) continue;
    const claim = await one(`INSERT INTO report_mail AS r (key, attempts) VALUES ($1, 1)
      ON CONFLICT (key) DO UPDATE SET attempts=r.attempts+1, tried_at=now()
      WHERE r.sent_at IS NULL AND r.tried_at < now() - interval '1 hour' AND r.attempts < 72 RETURNING key`, [p.key]);
    if (!claim) continue;
    let ok = 0;
    for (const user of to) {
      try { await mail(p, user, deliver); ok += 1; }
      catch (e) { console.error(`Data email for ${p.name} failed:`, e.message); }
    }
    if (ok) { await q('UPDATE report_mail SET sent_at=now() WHERE key=$1', [p.key]); sent += ok; }
  }
  return sent;
}

/**
 * Whether to look for files to send. Every look wakes the database, so: after a start, once on each new day,
 * and hourly on the first three days of a month in case a send failed.
 */
function timeToCheck(last, now = new Date()) {
  const day = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  if (!last || day(last) !== day(now)) return true;
  return Number(day(now).slice(8)) <= 3 && now - last >= 60 * 60 * 1000;
}

module.exports = { timeToCheck, period, ended, hasData, file, mail, sendDue };
