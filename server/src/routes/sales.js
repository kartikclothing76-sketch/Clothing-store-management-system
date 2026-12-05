// Billing and sales reports
const express = require('express');
const { q, one, tx } = require('../db');
const { allow } = require('../auth');
const { fail, text, int, money, date, today, shopScope, actorName, log, sendExcel } = require('../util');
const S = require('../stock');
const { splitCombo, lineAmounts, financialYear, returnAmounts } = require('../billing');
const { STATES } = require('../states');
const pdf = require('../pdf');

const router = express.Router();
const sales = allow('shopkeeper');

router.get('/states', sales, (req, res) => res.json(Object.entries(STATES).map(([code, name]) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name))));

router.post('/bills', sales, async (req, res) => {
  const b = req.body;
  const shopId = shopScope(req.user, b.shop_id);
  const percent = money(b.discount_percent || 0, 'Discount');
  if (percent > 90) fail('Discount cannot be more than 90%');
  if (!['Cash', 'UPI', 'Card'].includes(b.payment_mode)) fail('Choose a payment mode');
  const items = b.items ?? [];
  const sets = b.combos ?? [];
  if (!Array.isArray(items) || !Array.isArray(sets) || !(items.length + sets.length) || items.length + sets.length > 100) fail('Add between 1 and 100 items');
  const tally = (list, key, label) => {
    const wanted = new Map();
    for (const i of list) {
      const id = int(i[key], label);
      wanted.set(id, (wanted.get(id) || 0) + int(i.qty, 'Quantity', { max: 1000 }));
    }
    return wanted;
  };
  const wanted = tally(items, 'product_id', 'Product');
  const wantedCombos = tally(sets, 'combo_id', 'Combo');
  const customer = [text(b.customer_name, 'Customer name', { required: false, max: 80 }), text(b.customer_phone, 'Customer phone', { required: false, max: 15 })];

  // IGST applies only when the goods are delivered to another state.
  const supplyState = text(b.supply_state, 'Delivery state', { required: false, max: 2 });
  if (supplyState && !STATES[supplyState]) fail('Choose a valid delivery state');
  const address = supplyState ? text(b.delivery_address, 'Delivery address', { max: 200 }) : '';
  if (supplyState && !customer[0]) fail('Customer name is required for delivery to another state');

  const saved = await tx(async (c) => {
    const shop = await S.activeShop(c, shopId);
    if (supplyState && !shop.gstin) fail('Add the shop GSTIN (Shops page) before billing a delivery to another state');
    // Delivery inside the shop's own state is an ordinary CGST + SGST sale.
    const interstate = Boolean(supplyState) && supplyState !== shop.gstin.slice(0, 2);
    await S.lock(c, [['shop', shopId]]);
    const lines = [];
    const flat = (await one('SELECT theme FROM brand WHERE id=1', [], c))?.theme === 'books' ? 0 : null;
    const line = (p, qty, off = 0, combo = '') => {
      const a = lineAmounts(p.price, qty, percent, off, flat);
      lines.push({ p, qty, combo, ...a, igst: 0, ...(interstate && { igst: a.cgst + a.sgst, cgst: 0, sgst: 0 }) });
    };
    for (const [productId, qty] of wanted) line(await S.activeProduct(c, productId), qty);
    // A combo is billed as its separate products, so each one leaves stock and can be returned.
    for (const [comboId, count] of wantedCombos) {
      const combo = await one('SELECT * FROM combos WHERE id=$1 AND active FOR SHARE', [comboId], c);
      if (!combo) fail('Combo not found', 404);
      const parts = [];
      for (const i of await q('SELECT product_id, qty FROM combo_items WHERE combo_id=$1 ORDER BY product_id', [comboId], c)) {
        const p = await S.activeProduct(c, i.product_id);
        const qty = i.qty * count;
        parts.push({ p, qty, value: Math.round(p.price * 100) * qty });
      }
      const price = Math.round(combo.price * 100) * count;
      if (price > parts.reduce((t, x) => t + x.value, 0)) fail(`Combo "${combo.name}" now costs more than its items. Create it again with a lower price.`, 409);
      const shares = splitCombo(price, parts.map((x) => x.value));
      parts.forEach((x, i) => line(x.p, x.qty, x.value - shares[i], combo.name));
    }
    const sum = (k) => lines.reduce((t, l) => t + l[k], 0) / 100;
    const fy = financialYear(today());
    const { last_no: no } = await one(
      `INSERT INTO bill_counters (shop_id, fy, last_no) VALUES ($1,$2,1)
       ON CONFLICT (shop_id, fy) DO UPDATE SET last_no=bill_counters.last_no+1 RETURNING last_no`, [shopId, fy], c);
    const billNo = `S${shopId}/${fy}/${String(no).padStart(5, '0')}`;
    const bill = await one(
      `INSERT INTO bills (bill_no, shop_id, shop_name, shop_address, shop_phone, shop_gstin, customer_name, customer_phone,
         payment_mode, discount_percent, discount, taxable, cgst, sgst, total, created_by, supply_state, delivery_address, igst)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`,
      [billNo, shopId, shop.name, shop.address, shop.phone, shop.gstin, ...customer, b.payment_mode, percent,
        sum('discount'), sum('taxable'), sum('cgst'), sum('sgst'), sum('total'), req.user.id,
        interstate ? supplyState : '', interstate ? address : '', sum('igst')], c);
    for (const l of lines) {
      await q(`INSERT INTO bill_items (bill_id, product_id, name, category, hsn, qty, price, gst_rate, discount, taxable, cgst, sgst, total, igst, combo)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [bill.id, l.p.id, `${l.p.name} ${l.p.size}`.trim(), l.p.category, l.p.hsn, l.qty, l.p.price, l.rate,
          l.discount / 100, l.taxable / 100, l.cgst / 100, l.sgst / 100, l.total / 100, l.igst / 100, l.combo], c);
      await S.change(c, 'shop', shopId, l.p.id, -l.qty);
      await S.record(c, { productId: l.p.id, qty: l.qty, kind: 'sale', from: ['shop', shopId], note: billNo, userId: req.user.id });
    }
    await log(req, 'bill.create', billNo, req.user.id, c);
    return { id: bill.id, bill_no: billNo };
  });
  res.status(201).json(saved);
});

router.get('/bills', sales, async (req, res) => {
  const term = text(req.query.q, 'Search', { required: false, max: 60 });
  const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
  res.json(await q(`SELECT id, bill_no, shop_name, customer_name, customer_phone, payment_mode, total, created_at, status,
      (SELECT COALESCE(SUM(r.total),0) FROM returns r WHERE r.bill_id=bills.id) AS returned FROM bills
    WHERE ($1::int IS NULL OR shop_id=$1) AND (bill_no ILIKE $2 OR customer_name ILIKE $2 OR customer_phone ILIKE $2)
    ORDER BY id DESC LIMIT 200`, [shopScope(req.user, req.query.shop_id, { required: false }), like]));
});

const sameDay = (at) => at.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) === today();
/** Last day on which a credit note can still reduce GST: 30 November after the sale's financial year. */
const creditDeadline = (at) => {
  const [y, m] = at.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).split('-').map(Number);
  return `${m >= 4 ? y + 1 : y}-11-30`;
};

async function loadBill(req) {
  const bill = await one(`SELECT b.*, ${actorName(req.user)} AS user_name FROM bills b JOIN users u ON u.id=b.created_by WHERE b.id=$1`,
    [int(req.params.id, 'Bill')]);
  if (!bill) fail('Bill not found', 404);
  shopScope(req.user, bill.shop_id);
  bill.supply_state_name = STATES[bill.supply_state] || '';
  const items = await q(`SELECT i.*, COALESCE((SELECT SUM(qty) FROM return_items ri WHERE ri.bill_item_id=i.id),0)::int AS returned_qty
    FROM bill_items i WHERE i.bill_id=$1 ORDER BY i.id`, [bill.id]);
  return { bill, items };
}
router.get('/bills/:id', sales, async (req, res) => {
  const { bill, items } = await loadBill(req);
  const returns = await q('SELECT * FROM returns WHERE bill_id=$1 ORDER BY id', [bill.id]);
  res.json({
    ...bill, items, returns,
    can_cancel: bill.status === 'active' && !returns.length && sameDay(bill.created_at),
    can_return: bill.status === 'active' && items.some((i) => i.returned_qty < i.qty),
    credit_deadline: creditDeadline(bill.created_at),
  });
});
router.get('/bills/:id/pdf', sales, async (req, res) => {
  const { bill, items } = await loadBill(req);
  const format = req.query.format === 'thermal' ? 'thermal' : 'a4';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${bill.bill_no.replace(/\//g, '-')}-${format}.pdf"`);
  const doc = pdf[format](bill, items);
  doc.pipe(res);
  doc.end();
});

/** Lock a bill for a change. */
async function billForUpdate(c, req) {
  const bill = await one('SELECT * FROM bills WHERE id=$1 FOR UPDATE', [int(req.params.id, 'Bill')], c);
  if (!bill) fail('Bill not found', 404);
  shopScope(req.user, bill.shop_id);
  if (bill.status === 'cancelled') fail('This bill is already cancelled', 409);
  await S.activeShop(c, bill.shop_id);
  await S.lock(c, [['shop', bill.shop_id]]);
  return bill;
}
async function putBack(c, { shopId, productId, qty, kind, note, userId }) {
  const product = await one('SELECT name, active FROM products WHERE id=$1 FOR SHARE', [productId], c);
  if (!product.active) fail(`${product.name} has been removed from the catalog, so it cannot go back into stock`, 409);
  await S.change(c, 'shop', shopId, productId, qty);
  await S.record(c, { productId, qty, kind, to: ['shop', shopId], note, userId });
}

// Cancellation is for a wrong bill noticed the same day. Later corrections are returns with a credit note.
router.post('/bills/:id/cancel', sales, async (req, res) => {
  const reason = text(req.body.reason, 'Reason');
  await tx(async (c) => {
    const bill = await billForUpdate(c, req);
    if (!sameDay(bill.created_at)) fail('Only today\'s bills can be cancelled. Use a return instead.', 409);
    if (await one('SELECT 1 FROM returns WHERE bill_id=$1', [bill.id], c)) fail('This bill has returns, so it cannot be cancelled', 409);
    for (const i of await q('SELECT * FROM bill_items WHERE bill_id=$1 ORDER BY product_id', [bill.id], c)) {
      await putBack(c, { shopId: bill.shop_id, productId: i.product_id, qty: i.qty, kind: 'cancel', note: bill.bill_no, userId: req.user.id });
    }
    await q(`UPDATE bills SET status='cancelled', cancel_reason=$1, cancelled_by=$2, cancelled_at=now() WHERE id=$3`, [reason, req.user.id, bill.id], c);
    await log(req, 'bill.cancel', `${bill.bill_no}: ${reason}`, req.user.id, c);
  });
  res.json({ ok: true });
});

router.post('/bills/:id/returns', sales, async (req, res) => {
  const reason = text(req.body.reason, 'Reason');
  const mode = req.body.refund_mode;
  if (!['Cash', 'UPI', 'Card', 'Exchange'].includes(mode)) fail('Choose how the money is given back');
  const lines = Array.isArray(req.body.items) ? req.body.items : [];
  if (!lines.length || lines.length > 100) fail('Choose at least one item to return');
  const id = await tx(async (c) => {
    const bill = await billForUpdate(c, req);
    const seen = new Set();
    const out = [];
    for (const line of lines) {
      const itemId = int(line.bill_item_id, 'Item');
      if (seen.has(itemId)) fail('An item is listed twice');
      seen.add(itemId);
      const item = await one('SELECT * FROM bill_items WHERE id=$1 AND bill_id=$2', [itemId, bill.id], c);
      if (!item) fail('That item is not on this bill', 404);
      const { n: before } = await one('SELECT COALESCE(SUM(qty),0)::int AS n FROM return_items WHERE bill_item_id=$1', [itemId], c);
      const qty = int(line.qty, 'Quantity', { max: 100000 });
      if (qty > item.qty - before) fail(`Only ${item.qty - before} of ${item.name} can still be returned`, 409);
      out.push({ item, qty, restock: line.restock !== false, ...returnAmounts(item, before, qty) });
    }
    const sum = (k) => out.reduce((t, l) => t + l[k], 0) / 100;
    const fy = financialYear(today());
    const { last_no: no } = await one(`INSERT INTO credit_counters (shop_id, fy, last_no) VALUES ($1,$2,1)
      ON CONFLICT (shop_id, fy) DO UPDATE SET last_no=credit_counters.last_no+1 RETURNING last_no`, [bill.shop_id, fy], c);
    const creditNo = `CN${bill.shop_id}/${fy}/${String(no).padStart(5, '0')}`;
    const ret = await one(`INSERT INTO returns (credit_no, bill_id, shop_id, reason, refund_mode, taxable, cgst, sgst, igst, discount, total, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [creditNo, bill.id, bill.shop_id, reason, mode, sum('taxable'), sum('cgst'), sum('sgst'), sum('igst'), sum('discount'), sum('total'), req.user.id], c);
    for (const l of out.sort((a, b) => a.item.product_id - b.item.product_id)) {
      await q(`INSERT INTO return_items (return_id, bill_item_id, qty, restocked, taxable, cgst, sgst, igst, discount, total)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [ret.id, l.item.id, l.qty, l.restock, l.taxable / 100, l.cgst / 100, l.sgst / 100, l.igst / 100, l.discount / 100, l.total / 100], c);
      if (l.restock) await putBack(c, { shopId: bill.shop_id, productId: l.item.product_id, qty: l.qty, kind: 'return', note: creditNo, userId: req.user.id });
    }
    await log(req, 'bill.return', `${creditNo} against ${bill.bill_no}: ${reason}`, req.user.id, c);
    return ret.id;
  });
  res.status(201).json({ id });
});

router.get('/returns/:id', sales, async (req, res) => {
  const ret = await one(`SELECT r.*, b.bill_no, b.created_at AS bill_date, b.shop_name, b.shop_address, b.shop_phone, b.shop_gstin,
      b.customer_name, b.customer_phone, b.supply_state, b.delivery_address
    FROM returns r JOIN bills b ON b.id=r.bill_id WHERE r.id=$1`, [int(req.params.id, 'Return')]);
  if (!ret) fail('Credit note not found', 404);
  shopScope(req.user, ret.shop_id);
  const items = await q(`SELECT ri.*, i.name, i.combo, i.hsn, i.gst_rate, i.price FROM return_items ri
    JOIN bill_items i ON i.id=ri.bill_item_id WHERE ri.return_id=$1 ORDER BY ri.id`, [ret.id]);
  res.json({ ...ret, supply_state_name: STATES[ret.supply_state] || '', items });
});

/** period: day | week (Mon-Sun) | month | year (calendar) | fy (Apr-Mar) */
async function range(period, on) {
  if (period === 'fy') {
    const [y, m] = on.split('-').map(Number);
    const s = m >= 4 ? y : y - 1;
    return { from: `${s}-04-01`, to: `${s + 1}-03-31` };
  }
  if (!['day', 'week', 'month', 'year'].includes(period)) fail('Unknown period');
  return one(`SELECT date_trunc($1,$2::date)::date AS "from",
    (date_trunc($1,$2::date) + ('1 ' || $1)::interval - interval '1 day')::date AS "to"`, [period, on]);
}

router.get('/reports/sales', sales, async (req, res) => {
  const period = req.query.period || 'day';
  const { from, to } = await range(period, date(req.query.date || today(), 'Date'));
  const params = [from, to, shopScope(req.user, req.query.shop_id, { required: false })];
  const where = `b.created_at >= $1::date AND b.created_at < $2::date + 1 AND ($3::int IS NULL OR b.shop_id=$3)`;
  const bills = await q(`SELECT b.id, b.bill_no, b.shop_name, b.created_at, b.customer_name, b.payment_mode, b.status,
    b.discount, b.taxable, b.cgst, b.sgst, b.igst, b.total FROM bills b WHERE ${where} ORDER BY b.id DESC`, params);
  const returns = await q(`SELECT r.id, r.credit_no, r.created_at, r.refund_mode, r.discount, r.taxable, r.cgst, r.sgst, r.igst, r.total,
    x.bill_no, x.shop_name, x.customer_name FROM returns r JOIN bills x ON x.id=r.bill_id
    WHERE ${where.replace(/b\./g, 'r.')} ORDER BY r.id DESC`, params);
  // Money by how it was paid: bills that stand, less refunds given back the same way.
  const payments = { Cash: 0, UPI: 0, Card: 0, Exchange: 0 }; // in paise
  for (const b of bills) if (b.status === 'active') payments[b.payment_mode] += Math.round(b.total * 100);
  for (const r of returns) payments[r.refund_mode] -= Math.round(r.total * 100);
  const split = {
    cash: payments.Cash / 100, upi: payments.UPI / 100, card: payments.Card / 100,
    digital: (payments.UPI + payments.Card) / 100, exchange: -payments.Exchange / 100,
  };
  if (req.query.format === 'xlsx') {
    const when = (d) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
    const minus = ['discount', 'taxable', 'cgst', 'sgst', 'igst', 'total'];
    return sendExcel(res, `sales-${period}-${from}.xlsx`,
      [['Document no', 'bill_no'], ['Type', 'type', 14], ['Against bill', 'against'], ['Date', 'date', 22], ['Shop', 'shop_name'], ['Customer', 'customer_name'], ['Payment', 'payment_mode', 10],
        ['Discount', 'discount', 12], ['Taxable', 'taxable', 12], ['CGST', 'cgst', 10], ['SGST', 'sgst', 10], ['IGST', 'igst', 10], ['Total', 'total', 12]],
      [
        // Cancelled bills are listed (their numbers are used) with zero value.
        ...bills.map((b) => ({ ...b, type: b.status === 'cancelled' ? 'Cancelled' : 'Invoice', date: when(b.created_at),
          ...(b.status === 'cancelled' && Object.fromEntries(minus.map((k) => [k, 0]))) })),
        ...returns.map((r) => ({ ...r, bill_no: r.credit_no, against: r.bill_no, type: 'Credit note', date: when(r.created_at), payment_mode: r.refund_mode,
          ...Object.fromEntries(minus.map((k) => [k, -r[k]])) })),
      ],
      { name: 'Payments', columns: [['Paid by', 'by'], ['Net amount', 'amount', 14]], rows: [
        { by: 'Cash', amount: split.cash }, { by: 'UPI', amount: split.upi }, { by: 'Card', amount: split.card },
        { by: 'Digital (UPI + Card)', amount: split.digital }, { by: 'Exchange returns', amount: -split.exchange }] });
  }
  const entries = where.replace(/b\./g, 'e.');
  const summary = await one(`SELECT COALESCE(SUM(is_bill),0)::int AS bills, COALESCE(SUM(total),0) AS total, COALESCE(SUM(taxable),0) AS taxable,
    COALESCE(SUM(cgst),0) AS cgst, COALESCE(SUM(sgst),0) AS sgst, COALESCE(SUM(igst),0) AS igst, COALESCE(SUM(discount),0) AS discount,
    COALESCE(-SUM(total) FILTER (WHERE is_bill=0),0) AS returned FROM sales_entries e WHERE ${entries}`, params);
  const byCategory = await q(`SELECT l.category AS label, SUM(l.qty)::int AS qty, SUM(l.total) AS total
    FROM sales_lines l WHERE ${where.replace(/b\./g, 'l.')} GROUP BY 1 ORDER BY total DESC`, params);
  const unit = period === 'year' || period === 'fy' ? 'YYYY-MM' : period === 'day' ? 'HH24":00"' : 'YYYY-MM-DD';
  const timeline = await q(`SELECT to_char(e.created_at, '${unit}') AS label, SUM(is_bill)::int AS bills, SUM(total) AS total
    FROM sales_entries e WHERE ${entries} GROUP BY 1 ORDER BY 1`, params);
  res.json({ from, to, summary, payments: split, byCategory, timeline, bills: bills.slice(0, 500), returns: returns.slice(0, 500) });
});

module.exports = router;
