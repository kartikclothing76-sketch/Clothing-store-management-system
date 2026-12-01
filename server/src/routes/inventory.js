// Categories, products, stock, stock requests and alerts
const express = require('express');
const { q, one, tx } = require('../db');
const { allow } = require('../auth');
const { fail, text, int, money, shopScope, actorName, log, isBoss } = require('../util');
const S = require('../stock');
const { ean13 } = require('../barcode');

const router = express.Router();

router.get('/categories', async (req, res) => {
  res.json(await q('SELECT id, name, hsn FROM categories WHERE active ORDER BY name'));
});
router.post('/categories', allow('shopkeeper'), async (req, res) => {
  const row = await one('INSERT INTO categories (name, hsn) VALUES ($1,$2) RETURNING *',
    [text(req.body.name, 'Category name', { max: 60 }), text(req.body.hsn, 'HSN code', { required: false, max: 8 })]);
  await log(req, 'category.add', row.name);
  res.status(201).json(row);
});
const stockOf = async (c, where, id) =>
  (await one(`SELECT COALESCE(SUM(s.qty),0)::int AS n FROM stock s JOIN products p ON p.id=s.product_id WHERE ${where}=$1`, [id], c)).n;

router.delete('/categories/:id', allow('shopkeeper'), async (req, res) => {
  const id = int(req.params.id, 'Category');
  await tx(async (c) => {
    const cat = await one('SELECT * FROM categories WHERE id=$1 AND active FOR UPDATE', [id], c);
    if (!cat) fail('Category not found', 404);
    await q('SELECT id FROM products WHERE category_id=$1 FOR UPDATE', [id], c);
    const n = await stockOf(c, 'p.category_id', id);
    if (n > 0) fail(`${n} pieces of ${cat.name} are still in stock, so it cannot be removed`, 409);
    await q('UPDATE categories SET active=FALSE WHERE id=$1', [id], c);
    await q('UPDATE products SET active=FALSE WHERE category_id=$1', [id], c);
    await dropCombos(c, 'p.category_id', id);
    await q(`UPDATE requests SET status='rejected', closed_at=now() WHERE status='pending' AND product_id IN (SELECT id FROM products WHERE category_id=$1)`, [id], c);
    await q('UPDATE alerts SET resolved_at=now() WHERE category_id=$1 AND resolved_at IS NULL', [id], c);
    await log(req, 'category.remove', cat.name, req.user.id, c);
  });
  res.json({ ok: true });
});

router.get('/products', async (req, res) => {
  res.json(await q(`SELECT p.id, p.name, p.size, p.price, p.barcode, p.category_id, c.name AS category, ph.version::text AS photo FROM products p
    JOIN categories c ON c.id=p.category_id LEFT JOIN product_photos ph ON ph.product_id=p.id WHERE p.active ORDER BY c.name, p.name, p.size`));
});
const barcodeText = (v) => {
  const code = text(v, 'Barcode', { required: false, max: 32 });
  if (code && !/^[A-Za-z0-9-]{4,32}$/.test(code)) fail('Barcode: 4 to 32 letters, numbers or dashes');
  return code;
};
const barcodeTaken = async (code, exceptId = 0, c) => {
  if (code && await one('SELECT 1 FROM products WHERE barcode=$1 AND active AND id<>$2', [code, exceptId], c)) fail('Another product already uses this barcode', 409);
};
router.post('/products', allow('main_storage'), async (req, res) => {
  const categoryId = int(req.body.category_id, 'Category');
  if (!(await one('SELECT 1 FROM categories WHERE id=$1 AND active', [categoryId]))) fail('Category not found', 404);
  const values = [categoryId, text(req.body.name, 'Product name', { max: 80 }), text(req.body.size, 'Size', { required: false, max: 20 }), money(req.body.price, 'Price', { min: 1 })];
  const given = barcodeText(req.body.barcode);
  const row = await tx(async (c) => {
    await barcodeTaken(given, 0, c);
    const p = await one('INSERT INTO products (category_id, name, size, price, barcode) VALUES ($1,$2,$3,$4,$5) RETURNING *', [...values, given], c);
    // The maker's barcode if scanned in, otherwise an in-store code.
    if (!given) p.barcode = (await one('UPDATE products SET barcode=$1 WHERE id=$2 RETURNING barcode', [ean13(p.id), p.id], c)).barcode;
    return p;
  });
  await log(req, 'product.add', `${row.name} ${row.size}`);
  res.status(201).json(row);
});
router.put('/products/:id/barcode', allow('main_storage'), async (req, res) => {
  const id = int(req.params.id, 'Product');
  const code = barcodeText(req.body.barcode) || ean13(id);
  await barcodeTaken(code, id);
  const row = await one('UPDATE products SET barcode=$1 WHERE id=$2 AND active RETURNING *', [code, id]);
  if (!row) fail('Product not found', 404);
  await log(req, 'product.barcode', `${row.name} ${row.size}: ${code}`);
  res.json(row);
});
// The browser shrinks the picture first; `photo` is a data URL, or null to remove it.
router.put('/products/:id/photo', allow('main_storage'), async (req, res) => {
  const id = int(req.params.id, 'Product');
  const p = await one('SELECT name, size FROM products WHERE id=$1 AND active', [id]);
  if (!p) fail('Product not found', 404);
  if (req.body.photo === null) await q('DELETE FROM product_photos WHERE product_id=$1', [id]);
  else {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(String(req.body.photo));
    const data = m && Buffer.from(m[2], 'base64');
    const real = data && (m[1] === 'image/jpeg' ? data[0] === 0xff && data[1] === 0xd8
      : m[1] === 'image/png' ? data.subarray(1, 4).toString() === 'PNG' : data.subarray(8, 12).toString() === 'WEBP');
    if (!real || data.length > 120000) fail('Choose a JPG, PNG or WebP picture');
    await q(`INSERT INTO product_photos (product_id, mime, data, version) VALUES ($1,$2,$3,$4)
      ON CONFLICT (product_id) DO UPDATE SET mime=$2, data=$3, version=$4`, [id, m[1], data, Date.now()]);
  }
  await log(req, 'product.photo', `${p.name} ${p.size}`);
  res.json({ ok: true });
});
router.put('/products/:id', allow(), async (req, res) => {
  const row = await one('UPDATE products SET price=$1 WHERE id=$2 AND active RETURNING *',
    [money(req.body.price, 'Price', { min: 1 }), int(req.params.id, 'Product')]);
  if (!row) fail('Product not found', 404);
  await log(req, 'product.price', `${row.name} ${row.size}: ${row.price}`);
  res.json(row);
});
router.delete('/products/:id', allow(), async (req, res) => {
  const id = int(req.params.id, 'Product');
  await tx(async (c) => {
    const p = await one('SELECT * FROM products WHERE id=$1 AND active FOR UPDATE', [id], c);
    if (!p) fail('Product not found', 404);
    const n = await stockOf(c, 'p.id', id);
    if (n > 0) fail(`${n} pieces are still in stock, so it cannot be removed`, 409);
    await q('UPDATE products SET active=FALSE WHERE id=$1', [id], c);
    await dropCombos(c, 'p.id', id);
    await q(`UPDATE requests SET status='rejected', closed_at=now() WHERE status='pending' AND product_id=$1`, [id], c);
    await log(req, 'product.remove', `${p.name} ${p.size}`, req.user.id, c);
  });
  res.json({ ok: true });
});

// ---- Combos ----
const dropCombos = (c, where, id) => q(
  `UPDATE combos SET active=FALSE WHERE id IN (SELECT ci.combo_id FROM combo_items ci JOIN products p ON p.id=ci.product_id WHERE ${where}=$1)`, [id], c);

router.get('/combos', async (req, res) => {
  res.json(await q(`SELECT cb.id, cb.name, cb.price,
      json_agg(json_build_object('product_id', p.id, 'qty', ci.qty, 'name', p.name, 'size', p.size, 'price', p.price) ORDER BY p.id) AS items
    FROM combos cb JOIN combo_items ci ON ci.combo_id=cb.id JOIN products p ON p.id=ci.product_id
    WHERE cb.active GROUP BY cb.id ORDER BY cb.name`));
});
// A combo sets a selling price, so only an owner or admin makes one.
router.post('/combos', allow(), async (req, res) => {
  const name = text(req.body.name, 'Combo name', { max: 60 });
  const price = money(req.body.price, 'Combo price', { min: 1 });
  const wanted = new Map();
  for (const i of Array.isArray(req.body.items) ? req.body.items : []) {
    const id = int(i.product_id, 'Product');
    wanted.set(id, (wanted.get(id) || 0) + int(i.qty, 'Quantity', { max: 20 }));
  }
  const pieces = [...wanted.values()].reduce((t, n) => t + n, 0);
  if (pieces < 2 || pieces > 20) fail('A combo needs 2 to 20 pieces');
  const id = await tx(async (c) => {
    let full = 0;
    for (const [productId, qty] of wanted) full += Math.round((await S.activeProduct(c, productId)).price * 100) * qty;
    if (Math.round(price * 100) > full) fail(`The combo price cannot be more than the items' total of ₹${(full / 100).toFixed(2)}`);
    const combo = await one('INSERT INTO combos (name, price) VALUES ($1,$2) RETURNING id', [name, price], c);
    for (const [productId, qty] of wanted) await q('INSERT INTO combo_items (combo_id, product_id, qty) VALUES ($1,$2,$3)', [combo.id, productId, qty], c);
    await log(req, 'combo.add', `${name} ${price}`, req.user.id, c);
    return combo.id;
  });
  res.status(201).json({ id });
});
router.delete('/combos/:id', allow(), async (req, res) => {
  const row = await one('UPDATE combos SET active=FALSE WHERE id=$1 AND active RETURNING name', [int(req.params.id, 'Combo')]);
  if (!row) fail('Combo not found', 404);
  await log(req, 'combo.remove', row.name);
  res.json({ ok: true });
});

// ---- Stock ----
/** Which role may see which location. */
function viewPlace(user, location, shop) {
  const roles = { main: ['main_storage'], storage: ['main_storage', 'shop_storage', 'shopkeeper'], shop: ['shopkeeper', 'shop_storage'] };
  if (!roles[location]) fail('Unknown location');
  if (!isBoss(user) && !roles[location].includes(user.role)) fail('You do not have permission for this', 403);
  return [location, location === 'main' ? 0 : shopScope(user, shop)];
}
/** Which role may add or correct stock at a location. */
function managePlace(user, location, shop) {
  const roles = { main: 'main_storage', storage: 'shop_storage', shop: null };
  if (!(location in roles)) fail('Unknown location');
  if (!isBoss(user) && user.role !== roles[location]) fail('You do not have permission for this', 403);
  return [location, location === 'main' ? 0 : shopScope(user, shop)];
}

router.get('/stock', async (req, res) => {
  const [location, shopId] = viewPlace(req.user, req.query.location, req.query.shop_id);
  res.json(await q(`SELECT p.id AS product_id, p.name, p.size, p.price, p.barcode, c.id AS category_id, c.name AS category, COALESCE(s.qty,0) AS qty, ph.version::text AS photo
    FROM products p JOIN categories c ON c.id=p.category_id
    LEFT JOIN product_photos ph ON ph.product_id=p.id
    LEFT JOIN stock s ON s.product_id=p.id AND s.location=$1 AND s.shop_id=$2
    WHERE p.active ORDER BY c.name, p.name, p.size`, [location, shopId]));
});

// New goods from a supplier enter only the main storage.
router.post('/stock/receive', allow('main_storage'), async (req, res) => {
  const productId = int(req.body.product_id, 'Product');
  const qty = int(req.body.qty, 'Quantity');
  const note = text(req.body.note, 'Note', { required: false });
  await tx(async (c) => {
    await S.activeProduct(c, productId);
    // With one shop the supplier's goods go straight into its storage.
    const only = await S.oneShop(c);
    const [place, shopId] = only ? ['storage', only] : ['main', 0];
    await S.lock(c, [[place, shopId]]);
    await S.change(c, place, shopId, productId, qty);
    await S.record(c, { productId, qty, kind: 'receive', to: [place, shopId], note, userId: req.user.id });
    await log(req, 'stock.receive', `product ${productId} x ${qty}`, req.user.id, c);
  });
  res.status(201).json({ ok: true });
});

router.post('/stock/transfer', allow('main_storage', 'shop_storage'), async (req, res) => {
  const to = req.body.to;
  if (to !== 'storage' && to !== 'shop') fail('Choose where to send the stock');
  if (!isBoss(req.user) && req.user.role !== (to === 'storage' ? 'main_storage' : 'shop_storage')) fail('You do not have permission for this', 403);
  const args = {
    to, shopId: shopScope(req.user, req.body.shop_id), productId: int(req.body.product_id, 'Product'),
    qty: int(req.body.qty, 'Quantity'), note: text(req.body.note, 'Note', { required: false }), userId: req.user.id,
  };
  await tx(async (c) => {
    await S.transfer(c, args);
    await log(req, 'stock.transfer', `product ${args.productId} x ${args.qty} to ${to} of shop ${args.shopId}`, req.user.id, c);
  });
  res.status(201).json({ ok: true });
});

// Corrections for damage, loss or counting mistakes. A reason is mandatory.
router.post('/stock/adjust', allow('main_storage', 'shop_storage'), async (req, res) => {
  const [location, shopId] = managePlace(req.user, req.body.location, req.body.shop_id);
  const productId = int(req.body.product_id, 'Product');
  const delta = int(req.body.delta, 'Change', { min: -1000000 });
  if (!delta) fail('Change cannot be zero');
  const note = text(req.body.note, 'Reason');
  await tx(async (c) => {
    if (location !== 'main') await S.activeShop(c, shopId);
    else if (await S.oneShop(c)) fail('There is only one shop, so use its shop storage', 409);
    await S.activeProduct(c, productId);
    await S.lock(c, [[location, shopId]]);
    await S.change(c, location, shopId, productId, delta);
    await S.record(c, { productId, qty: delta, kind: 'adjust', to: [location, shopId], note, userId: req.user.id });
    await log(req, 'stock.adjust', `product ${productId} ${delta} at ${location} ${shopId}: ${note}`, req.user.id, c);
  });
  res.status(201).json({ ok: true });
});

router.get('/stock/history', async (req, res) => {
  const [location, shopId] = viewPlace(req.user, req.query.location, req.query.shop_id);
  res.json(await q(`SELECT m.id, m.kind, m.qty, m.note, m.created_at, p.name, p.size, ${actorName(req.user)} AS user_name,
      CASE WHEN m.kind='adjust' THEN m.qty WHEN m.to_location=$1 AND m.to_shop=$2 THEN m.qty ELSE -m.qty END AS change
    FROM movements m JOIN products p ON p.id=m.product_id JOIN users u ON u.id=m.user_id
    WHERE (m.to_location=$1 AND m.to_shop=$2) OR (m.from_location=$1 AND m.from_shop=$2)
    ORDER BY m.id DESC LIMIT 200`, [location, shopId]));
});

// ---- Requests from shop keeper to the shop's storage manager ----
router.get('/requests', allow('shopkeeper', 'shop_storage'), async (req, res) => {
  const shopId = shopScope(req.user, req.query.shop_id, { required: false });
  res.json(await q(`SELECT r.*, p.name, p.size, s.name AS shop_name, ${actorName(req.user)} AS user_name,
      COALESCE(st.qty,0) AS available
    FROM requests r JOIN products p ON p.id=r.product_id JOIN shops s ON s.id=r.shop_id JOIN users u ON u.id=r.created_by
    LEFT JOIN stock st ON st.location='storage' AND st.shop_id=r.shop_id AND st.product_id=r.product_id
    WHERE s.active AND ($1::int IS NULL OR r.shop_id=$1)
    ORDER BY (r.status='pending') DESC, r.id DESC LIMIT 200`, [shopId]));
});
router.post('/requests', allow('shopkeeper'), async (req, res) => {
  const shopId = shopScope(req.user, req.body.shop_id);
  const productId = int(req.body.product_id, 'Product');
  const qty = int(req.body.qty, 'Quantity');
  await tx(async (c) => {
    await S.activeShop(c, shopId);
    await S.activeProduct(c, productId);
    await q('INSERT INTO requests (shop_id, product_id, qty, created_by) VALUES ($1,$2,$3,$4)', [shopId, productId, qty, req.user.id], c);
    await log(req, 'request.add', `shop ${shopId} product ${productId} x ${qty}`, req.user.id, c);
  });
  res.status(201).json({ ok: true });
});
router.post('/requests/:id/:action', allow('shop_storage'), async (req, res) => {
  const { action } = req.params;
  if (action !== 'send' && action !== 'reject') fail('Not found', 404);
  await tx(async (c) => {
    const r = await one('SELECT * FROM requests WHERE id=$1 FOR UPDATE', [int(req.params.id, 'Request')], c);
    if (!r) fail('Request not found', 404);
    shopScope(req.user, r.shop_id);
    if (r.status !== 'pending') fail('This request is already closed', 409);
    let sent = 0;
    if (action === 'send') {
      sent = int(req.body.qty ?? r.qty, 'Quantity', { max: r.qty });
      await S.transfer(c, { to: 'shop', shopId: r.shop_id, productId: r.product_id, qty: sent, userId: req.user.id, note: `Request #${r.id}` });
    }
    await q('UPDATE requests SET status=$1, sent_qty=$2, closed_at=now() WHERE id=$3', [action === 'send' ? 'sent' : 'rejected', sent, r.id], c);
    await log(req, `request.${action}`, `#${r.id}`, req.user.id, c);
  });
  res.json({ ok: true });
});

// ---- Low stock notifications ----
router.get('/alerts', async (req, res) => {
  const { role, shop_id: shopId } = req.user;
  let where;
  const params = [];
  if (isBoss(req.user)) where = 'TRUE';
  else if (role === 'main_storage') where = `a.location='storage'`;
  else if (req.user.storekeeper) { where = 'a.shop_id=$1'; params.push(shopId); }
  else if (role === 'shop_storage') { where = `a.location='shop' AND a.shop_id=$1`; params.push(shopId); }
  else return res.json([]);
  res.json(await q(`SELECT a.id, a.location, a.shop_id, a.qty, a.created_at, c.name AS category, s.name AS shop_name
    FROM alerts a JOIN categories c ON c.id=a.category_id JOIN shops s ON s.id=a.shop_id
    WHERE a.resolved_at IS NULL AND ${where} ORDER BY a.created_at DESC`, params));
});

module.exports = router;
module.exports.viewPlace = viewPlace;
