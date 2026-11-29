const { q, one } = require('./db');
const { fail } = require('./util');

// Alert when a category's total falls BELOW this number at a location.
const THRESHOLDS = { shop: 10, storage: 100 };

/** Serialise stock changes per location so totals and alerts stay correct. */
async function lock(client, places) {
  const keys = [...new Set(places.map(([loc, shop]) => `${loc}:${shop}`))].sort();
  for (const k of keys) await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [k]);
}

async function change(client, location, shopId, productId, delta) {
  if (delta < 0) {
    const row = await one(
      'UPDATE stock SET qty=qty+$4 WHERE location=$1 AND shop_id=$2 AND product_id=$3 AND qty+$4>=0 RETURNING qty',
      [location, shopId, productId, delta], client);
    if (!row) {
      const p = await one('SELECT name, size FROM products WHERE id=$1', [productId], client);
      fail(`Not enough stock of ${p.name} ${p.size}`.trim(), 409);
    }
  } else {
    await q(`INSERT INTO stock (location, shop_id, product_id, qty) VALUES ($1,$2,$3,$4)
             ON CONFLICT (location, shop_id, product_id) DO UPDATE SET qty=stock.qty+$4`,
      [location, shopId, productId, delta], client);
  }
  if (THRESHOLDS[location]) await refreshAlert(client, location, shopId, productId);
}

async function refreshAlert(client, location, shopId, productId) {
  const { category_id: categoryId } = await one('SELECT category_id FROM products WHERE id=$1', [productId], client);
  const { total } = await one(
    `SELECT COALESCE(SUM(s.qty),0)::int AS total FROM stock s JOIN products p ON p.id=s.product_id
     WHERE s.location=$1 AND s.shop_id=$2 AND p.category_id=$3`, [location, shopId, categoryId], client);
  if (total < THRESHOLDS[location]) {
    await q(`INSERT INTO alerts (location, shop_id, category_id, qty) VALUES ($1,$2,$3,$4)
             ON CONFLICT (location, shop_id, category_id) WHERE resolved_at IS NULL DO UPDATE SET qty=$4`,
      [location, shopId, categoryId, total], client);
  } else {
    await q('UPDATE alerts SET resolved_at=now() WHERE location=$1 AND shop_id=$2 AND category_id=$3 AND resolved_at IS NULL',
      [location, shopId, categoryId], client);
  }
}

const record = (client, m) => q(
  `INSERT INTO movements (product_id, qty, kind, from_location, from_shop, to_location, to_shop, note, user_id)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  [m.productId, m.qty, m.kind, m.from?.[0] ?? null, m.from?.[1] ?? null, m.to?.[0] ?? null, m.to?.[1] ?? null, m.note || '', m.userId], client);

async function activeShop(client, shopId) {
  const shop = await one('SELECT * FROM shops WHERE id=$1 AND active FOR SHARE', [shopId], client);
  if (!shop) fail('Shop not found', 404);
  return shop;
}
async function activeProduct(client, productId) {
  const p = await one(
    `SELECT p.*, c.name AS category, c.hsn FROM products p JOIN categories c ON c.id=p.category_id
     WHERE p.id=$1 AND p.active FOR SHARE OF p`, [productId], client);
  if (!p) fail('Product not found', 404);
  return p;
}

/** Move stock: main -> storage, or storage -> shop. The source is always reduced. */
async function transfer(client, { shopId, to, productId, qty, userId, note }) {
  await activeShop(client, shopId);
  await activeProduct(client, productId);
  const from = to === 'storage' ? ['main', 0] : ['storage', shopId];
  const dest = [to, shopId];
  await lock(client, [from, dest]);
  await change(client, ...from, productId, -qty);
  await change(client, ...dest, productId, qty);
  await record(client, { productId, qty, kind: 'transfer', from, to: dest, note, userId });
}

module.exports = { THRESHOLDS, lock, change, record, transfer, activeShop, activeProduct };
