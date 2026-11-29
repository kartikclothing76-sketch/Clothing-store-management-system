// Dashboard figures, activity feed and global search. Everything is limited to what the role may see.
const express = require('express');
const { q, one } = require('../db');
const { text, today, isBoss } = require('../util');

const router = express.Router();

const sees = (u) => ({
  sales: isBoss(u) || u.role === 'shopkeeper',
  staff: isBoss(u) || u.role === 'shopkeeper',
});

/** SQL condition for the stock places a role works with. alias columns: <loc>, <shop> */
function places(u, loc, shop) {
  const own = Number(u.shop_id); // integer from our own users table
  if (isBoss(u)) return 'TRUE';
  if (u.role === 'main_storage') return `${loc} IN ('main','storage')`;
  return `(${loc} IN ('storage','shop') AND ${shop}=${own})`;
}

const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** Start of the current period, and the same number of days of the period before it. */
function windows(period, now) {
  const [y, m] = now.split('-').map(Number);
  const dow = (new Date(`${now}T00:00:00Z`).getUTCDay() + 6) % 7;
  let from, prevFrom;
  if (period === 'week') { from = addDays(now, -dow); prevFrom = addDays(from, -7); }
  else if (period === 'year') { from = `${y}-01-01`; prevFrom = `${y - 1}-01-01`; }
  else { from = `${y}-${String(m).padStart(2, '0')}-01`; prevFrom = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10); }
  const elapsed = Math.round((Date.parse(now) - Date.parse(from)) / 86400000);
  const prevTo = [addDays(prevFrom, elapsed), addDays(from, -1)].sort()[0];
  return { from, to: now, prevFrom, prevTo };
}

router.get('/dashboard', async (req, res) => {
  const u = req.user;
  const period = ['week', 'month', 'year'].includes(req.query.period) ? req.query.period : 'month';
  const w = windows(period, today());
  const shop = u.shop_id || null;
  const result = { period, ...w };

  // The queries do not depend on each other, so run them together: each is a round trip to the database.
  const salesFigures = async () => {
    if (!sees(u).sales) return undefined;
    const totals = (from, to) => one(
      `SELECT COALESCE(SUM(total),0) AS sales, COALESCE(SUM(is_bill),0)::int AS orders,
         COUNT(DISTINCT NULLIF(customer_phone,''))::int AS customers
       FROM sales_entries WHERE created_at >= $1::date AND created_at < $2::date + 1 AND ($3::int IS NULL OR shop_id=$3)`, [from, to, shop]);
    const step = period === 'year' ? 'month' : 'day';
    const [current, previous, series, best] = await Promise.all([
      totals(w.from, w.to),
      totals(w.prevFrom, w.prevTo),
      q(
        `SELECT d::date AS date, COALESCE(SUM(b.total),0) AS sales, COALESCE(SUM(b.is_bill),0)::int AS orders,
           COUNT(DISTINCT NULLIF(b.customer_phone,''))::int AS customers
         FROM generate_series($1::date, $2::date, ('1 ' || $3)::interval) d
         LEFT JOIN sales_entries b ON date_trunc($3, b.created_at)=date_trunc($3, d) AND ($4::int IS NULL OR b.shop_id=$4)
         GROUP BY d ORDER BY d`, [w.from, w.to, step, shop]),
      q(
        `SELECT product_id AS id, name, category, SUM(qty)::int AS sold FROM sales_lines
         WHERE created_at >= $1::date AND created_at < $2::date + 1 AND ($3::int IS NULL OR shop_id=$3)
         GROUP BY product_id, name, category HAVING SUM(qty) > 0 ORDER BY sold DESC, name LIMIT 5`, [w.from, w.to, shop]),
    ]);
    return { current, previous, series, best };
  };


  const visible = places(u, 's.location', 's.shop_id');
  const statusQuery = one(
    `SELECT COALESCE(SUM(s.qty),0)::int AS pieces,
       COUNT(*) FILTER (WHERE s.qty >= 10)::int AS available,
       COUNT(*) FILTER (WHERE s.qty BETWEEN 1 AND 9)::int AS low,
       COUNT(*) FILTER (WHERE s.qty = 0)::int AS out
     FROM stock s JOIN products p ON p.id=s.product_id LEFT JOIN shops sh ON sh.id=s.shop_id
     WHERE p.active AND (s.shop_id=0 OR sh.active) AND ${visible}`);
  // Net daily change in the visible places, used to draw the stock trend.
  const into = places(u, 'm.to_location', 'm.to_shop');
  const outOf = places(u, 'm.from_location', 'm.from_shop');
  const changesQuery = q(
    `SELECT m.created_at::date AS date, SUM(
        (CASE WHEN m.to_location IS NOT NULL AND ${into} THEN m.qty ELSE 0 END) -
        (CASE WHEN m.from_location IS NOT NULL AND ${outOf} THEN m.qty ELSE 0 END))::int AS net
     FROM movements m WHERE m.created_at >= $1::date GROUP BY 1`, [w.from]);
  const pendingQuery = u.role === 'main_storage' ? { n: 0 } : one(
    `SELECT COUNT(*)::int AS n FROM requests WHERE status='pending' AND ($1::int IS NULL OR shop_id=$1)`, [shop]);
  const [sales, status, changes, pending] = await Promise.all([salesFigures(), statusQuery, changesQuery, pendingQuery]);
  if (sales) result.sales = sales;
  const net = Object.fromEntries(changes.map((c) => [c.date, c.net]));
  let level = status.pieces;
  const trend = [];
  for (let d = w.to; d >= w.from; d = addDays(d, -1)) { trend.unshift(level); level -= net[d] || 0; }
  result.stock = { ...status, trend, openingPieces: level };

  result.pendingRequests = pending.n;
  res.json(result);
});

router.get('/activity', async (req, res) => {
  const u = req.user;
  const shop = u.shop_id || null;
  const queries = [];
  if (sees(u).sales) {
    queries.push(q(`SELECT 'bill' AS type, CASE WHEN status='cancelled' THEN 'Cancelled bill ' ELSE 'New bill ' END || bill_no AS title, total AS amount, shop_name AS detail, created_at AS at
      FROM bills WHERE ($1::int IS NULL OR shop_id=$1) ORDER BY id DESC LIMIT 8`, [shop]));
  }
  const into = places(u, 'm.to_location', 'm.to_shop');
  const outOf = places(u, 'm.from_location', 'm.from_shop');
  queries.push(q(
    `SELECT 'stock' AS type,
       CASE m.kind WHEN 'receive' THEN 'Stock received' WHEN 'transfer' THEN 'Stock sent' WHEN 'return' THEN 'Item returned'
         WHEN 'cancel' THEN 'Bill cancelled' ELSE 'Stock corrected' END AS title,
       p.name || ' ' || p.size || ' x ' || m.qty AS detail, m.created_at AS at
     FROM movements m JOIN products p ON p.id=m.product_id
     WHERE m.kind<>'sale' AND ((m.to_location IS NOT NULL AND ${into}) OR (m.from_location IS NOT NULL AND ${outOf}))
     ORDER BY m.id DESC LIMIT 8`));
  if (u.role !== 'main_storage') {
    queries.push(q(
      `SELECT 'request' AS type,
         CASE r.status WHEN 'pending' THEN 'Stock requested' WHEN 'sent' THEN 'Stock request sent' ELSE 'Stock request rejected' END AS title,
         p.name || ' ' || p.size || ' x ' || r.qty AS detail, COALESCE(r.closed_at, r.created_at) AS at
       FROM requests r JOIN products p ON p.id=r.product_id WHERE ($1::int IS NULL OR r.shop_id=$1)
       ORDER BY at DESC LIMIT 8`, [shop]));
  }
  if (sees(u).staff) {
    queries.push(q(
      `SELECT 'staff' AS type, 'Leave recorded' AS title, e.name AS detail, l.created_at AS at
       FROM leaves l JOIN employees e ON e.id=l.employee_id WHERE ($1::int IS NULL OR e.shop_id=$1) ORDER BY l.id DESC LIMIT 5`, [shop]));
    queries.push(q(
      `SELECT 'staff' AS type, 'Salary paid' AS title, e.name || ' (' || s.month || ')' AS detail, s.paid_at AS at
       FROM salary_payments s JOIN employees e ON e.id=s.employee_id WHERE ($1::int IS NULL OR e.shop_id=$1) ORDER BY s.paid_at DESC LIMIT 5`, [shop]));
  }
  const parts = (await Promise.all(queries)).flat();
  res.json(parts.sort((a, b) => b.at - a.at).slice(0, 20).map((a, id) => ({ id, ...a })));
});

router.get('/search', async (req, res) => {
  const u = req.user;
  const term = text(req.query.q, 'Search', { required: false, max: 60 });
  if (term.length < 2) return res.json({ products: [], bills: [], employees: [] });
  const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
  const shop = u.shop_id || null;
  res.json({
    products: await q(`SELECT p.id, p.name, p.size, p.price, c.name AS category FROM products p JOIN categories c ON c.id=p.category_id
      WHERE p.active AND (p.name || ' ' || p.size || ' ' || c.name || ' ' || p.barcode) ILIKE $1 ORDER BY p.name LIMIT 5`, [like]),
    bills: sees(u).sales ? await q(`SELECT id, bill_no, customer_name, total FROM bills
      WHERE (bill_no ILIKE $1 OR customer_name ILIKE $1 OR customer_phone ILIKE $1) AND ($2::int IS NULL OR shop_id=$2) ORDER BY id DESC LIMIT 5`, [like, shop]) : [],
    employees: sees(u).staff ? await q(`SELECT id, code, name FROM employees
      WHERE (name ILIKE $1 OR code ILIKE $1) AND ($2::int IS NULL OR shop_id=$2) ORDER BY name LIMIT 5`, [like, shop]) : [],
  });
});

module.exports = router;
