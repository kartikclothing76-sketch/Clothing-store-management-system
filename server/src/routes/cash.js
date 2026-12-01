// Daily cash counter: what was in the drawer, what came in, what went out, and what is carried to the next day.
const express = require('express');
const { q, one, tx } = require('../db');
const { allow } = require('../auth');
const { fail, text, money, date, today, shopScope, actorName, log } = require('../util');
const { activeShop } = require('../stock');
const { sendWorkbook, when } = require('../workbook');

const router = express.Router();
const counter = allow('shopkeeper');

const KINDS = { sale: 'Cash sale', cancel: 'Cancelled bill', refund: 'Cash refund', add: 'Cash added', take: 'Cash taken out', expense: 'Miscellaneous expense', kept: 'Sales (bills deleted)' };
const paise = (v) => Math.round(Number(v) * 100);

/** Cash lines of one shop that count, from `from` up to and including `to`. */
const lines = (viewer, shopId, from, to, client) => q(
  `SELECT l.created_at, l.kind, l.amount, l.note, ${actorName(viewer)} AS user_name
   FROM cash_lines l JOIN shops s ON s.id=l.shop_id LEFT JOIN users u ON u.id=l.user_id
   WHERE l.shop_id=$1 AND l.created_at>=s.cash_since AND l.created_at>=$2::date AND l.created_at<$3::date+1
   ORDER BY l.created_at`, [shopId, from, to], client);

/** Money in the counter before a day starts, or now when no day is given. */
const balance = async (shopId, before, client) => (await one(
  `SELECT COALESCE(SUM(l.amount),0) AS n FROM cash_lines l JOIN shops s ON s.id=l.shop_id
   WHERE l.shop_id=$1 AND l.created_at>=s.cash_since AND ($2::date IS NULL OR l.created_at<$2::date)`, [shopId, before], client)).n;

/** Split a run of lines into days, each opening with what the day before closed with. */
function byDay(opening, rows) {
  const days = new Map();
  let level = paise(opening);
  for (const r of rows) {
    const key = r.created_at.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    if (!days.has(key)) days.set(key, { date: key, opening: level, sale: 0, cancel: 0, refund: 0, add: 0, take: 0, expense: 0, kept: 0 });
    const day = days.get(key);
    day[r.kind] += paise(r.amount);
    level += paise(r.amount);
    day.closing = level;
  }
  return [...days.values()].map((d) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, k === 'date' ? v : v / 100])));
}

router.get('/cash', counter, async (req, res) => {
  const shopId = shopScope(req.user, req.query.shop_id);
  if (req.query.format === 'xlsx') {
    const month = String(req.query.month || today().slice(0, 7));
    const from = date(`${month}-01`, 'Month');
    const { to } = await one(`SELECT ($1::date + interval '1 month' - interval '1 day')::date AS "to"`, [from]);
    const [opening, rows] = [await balance(shopId, from), await lines(req.user, shopId, from, to)];
    return sendWorkbook(res, `cash-counter-${month}.xlsx`, [
      { name: 'Days', columns: [['Date', 'date', 14], ['Opening', 'opening'], ['Cash sales', 'sale'], ['Cancelled bills', 'cancel'], ['Cash refunds', 'refund'],
        ['Cash added', 'add'], ['Expenses', 'expense'], ['Taken out', 'take'], ['From deleted bills', 'kept'], ['Closing', 'closing']], rows: byDay(opening, rows) },
      { name: 'Entries', columns: [['Date', 'at', 22], ['Type', 'type', 22], ['Amount', 'amount', 14], ['Details', 'note', 40], ['By', 'user_name']],
        rows: rows.map((r) => ({ ...r, at: when(r.created_at), type: KINDS[r.kind] })) },
    ]);
  }
  const day = date(req.query.date || today(), 'Date');
  const [opening, rows, now] = await Promise.all([balance(shopId, day), lines(req.user, shopId, day, day), balance(shopId, null)]);
  const sums = byDay(opening, rows)[0] || { opening, sale: 0, cancel: 0, refund: 0, add: 0, take: 0, expense: 0, kept: 0, closing: opening };
  res.json({ ...sums, date: day, balance: now, entries: rows.reverse().map((r, id) => ({ id, ...r, type: KINDS[r.kind] })) });
});

router.post('/cash', counter, async (req, res) => {
  const shopId = shopScope(req.user, req.body.shop_id);
  const { kind } = req.body;
  if (!['add', 'take', 'expense'].includes(kind)) fail('Choose what to do with the cash');
  const amount = money(req.body.amount, 'Amount', { min: 0.01 });
  const note = text(req.body.note, 'What it was for', { required: kind === 'expense' });
  await tx(async (c) => {
    await activeShop(c, shopId);
    // One change at a time per counter, so the same money cannot be taken twice.
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`cash:${shopId}`]);
    if (kind !== 'add') {
      const have = await balance(shopId, null, c);
      if (paise(amount) > paise(have)) fail(`Only ₹${Math.max(0, have).toFixed(2)} is in the cash counter. Use "Add cash" first if the drawer has more.`, 409);
    }
    await q('INSERT INTO cash_entries (shop_id, kind, amount, note, created_by) VALUES ($1,$2,$3,$4,$5)', [shopId, kind, amount, note, req.user.id], c);
    await log(req, `cash.${kind}`, `shop ${shopId} ${amount} ${note}`.trim(), req.user.id, c);
  });
  res.status(201).json({ balance: await balance(shopId, null) });
});

module.exports = router;
module.exports.KINDS = KINDS;
module.exports.byDay = byDay;
module.exports.balance = balance;
