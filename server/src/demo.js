// Optional sample data for trying the app. Refuses to run on a database that already has shops.
const bcrypt = require('bcryptjs');
const { pool, q, one, tx, migrate } = require('./db');
const S = require('./stock');

(async () => {
  await migrate();
  if (await one('SELECT 1 FROM shops')) throw new Error('Demo data needs an empty database.');
  const password = process.env.DEMO_PASSWORD || 'Demo@1234';
  const hash = await bcrypt.hash(password, 10);
  await tx(async (c) => {
    const shop = await one(`INSERT INTO shops (name,address,phone,gstin) VALUES ('Demo Fashion - MG Road','12 MG Road, Pune','9800000000','27ABCDE1234F1Z5') RETURNING id`, [], c);
    let admin;
    for (const [name, username, role, shopId] of [
      ['Demo Admin', 'demo.admin', 'admin', null], ['Demo Owner', 'owner', 'owner', null], ['Demo Shopkeeper', 'shopkeeper', 'shopkeeper', shop.id],
      ['Demo Shop Storage', 'storage', 'shop_storage', shop.id], ['Demo Main Storage', 'mainstorage', 'main_storage', null]]) {
      const u = await one('INSERT INTO users (name,username,password_hash,role,shop_id) VALUES ($1,$2,$3,$4,$5) RETURNING id', [name, username, hash, role, shopId], c);
      admin ??= u.id;
    }
    for (const [category, hsn, items] of [
      ['Shirts', '6205', [['Formal Shirt', 'M', 899], ['Formal Shirt', 'L', 899]]],
      ['Jeans', '6203', [['Slim Jeans', '32', 1499]]],
      ['Sarees', '5007', [['Silk Saree', 'Free', 4500]]]]) {
      const cat = await one('INSERT INTO categories (name,hsn) VALUES ($1,$2) RETURNING id', [category, hsn], c);
      for (const [name, size, price] of items) {
        const p = await one('INSERT INTO products (category_id,name,size,price) VALUES ($1,$2,$3,$4) RETURNING id', [cat.id, name, size, price], c);
        await S.change(c, 'main', 0, p.id, 500);
        await S.record(c, { productId: p.id, qty: 500, kind: 'receive', to: ['main', 0], note: 'Opening stock', userId: admin });
        await S.transfer(c, { to: 'storage', shopId: shop.id, productId: p.id, qty: category === 'Sarees' ? 40 : 150, userId: admin });
        await S.transfer(c, { to: 'shop', shopId: shop.id, productId: p.id, qty: category === 'Sarees' ? 8 : 30, userId: admin });
      }
    }
    await q(`INSERT INTO employees (shop_id,code,name,phone,designation,salary,paid_leaves,join_date) VALUES
      ($1,'E001','Asha Patil','9811111111','Sales',18000,2,'2026-01-01'),($1,'E002','Ravi Kumar','9822222222','Cashier',20000,2,'2026-03-15')`, [shop.id], c);
  });
  await migrate(); // gives the demo products their barcodes
  console.log(`Demo data added. Users: demo.admin, owner, shopkeeper, storage, mainstorage. Password: ${password}`);
})().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => pool.end());
