// The app's name, title, logo and look; changing it empties the database after a backup; importing products from CSV.
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const JSZip = require('jszip');
const { parseString } = require('fast-csv');
const { q, one, tx } = require('../db');
const { adminOnly, checkPassword, allow } = require('../auth');
const { fail, text, log } = require('../util');
const S = require('../stock');
const { ean13 } = require('../barcode');

const router = express.Router();

const THEMES = {
  clothing: { name: 'FashionStore', title: 'Clothing Store Manager' },
  books: { name: 'BookStore', title: 'Book Store Manager' },
};
const brandRow = async () => (await one('SELECT name, title, theme, (logo IS NOT NULL) AS has_logo, extract(epoch FROM updated_at)::bigint AS v FROM brand WHERE id=1'))
  || { ...THEMES.clothing, theme: 'clothing', has_logo: false, v: 0 };

exports.publicBrand = async (req, res) => {
  const b = await brandRow();
  res.set('Cache-Control', 'no-cache').json({ name: b.name, title: b.title, theme: b.theme, logo: b.has_logo ? `/api/brand/logo?v=${b.v}` : '/fr-icon-192.png' });
};
exports.logo = async (req, res) => {
  const row = await one('SELECT logo FROM brand WHERE id=1');
  const m = row?.logo && /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(row.logo);
  if (!m) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=31536000, immutable').type(m[1]).send(Buffer.from(m[2], 'base64'));
};
exports.manifest = async (req, res) => {
  const b = await brandRow();
  const icon = b.has_logo ? `/api/brand/logo?v=${b.v}` : null;
  res.type('application/manifest+json').set('Cache-Control', 'no-cache').json({
    id: '/', name: `${b.name} - ${b.title}`, short_name: b.name.slice(0, 12), start_url: '/', scope: '/', display: 'standalone',
    background_color: '#ffffff', theme_color: '#ffffff',
    icons: icon ? [{ src: icon, sizes: '256x256', type: 'image/png' }, { src: icon, sizes: '256x256', type: 'image/png', purpose: 'maskable' }]
      : [{ src: '/fr-icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/fr-icon-512.png', sizes: '512x512', type: 'image/png' }, { src: '/fr-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
  });
};

// ---- backup: one CSV file for every table, in one zip ----
const TABLES = [...require('fs').readFileSync(require('path').join(__dirname, '../schema.sql'), 'utf8')
  .matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]).filter((t) => !['brand', 'login_failures', 'product_photos'].includes(t));

const cell = (v) => {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v);
  const s = String(v);
  return typeof v === 'string' && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // a spreadsheet must not run a cell as a formula
};
const quote = (v) => { const s = cell(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (rows, header) => {
  const cols = header || (rows[0] ? Object.keys(rows[0]) : []);
  return `﻿${[cols.join(','), ...rows.map((r) => cols.map((c) => quote(r[c])).join(','))].join('\r\n')}\r\n`;
};

const issued = new Map(); // backup id -> { admin, until }

router.get(['/admin/backup', '/admin/theme-backup'], adminOnly, async (req, res) => {
  const zip = new JSZip();
  for (const t of TABLES) {
    const rows = await q(`SELECT * FROM ${t}`);
    zip.file(`${t}.csv`, csv(rows));
  }
  // The same products in the format the import accepts, so they can be put back or moved to the new store.
  const products = await q(`SELECT c.name AS category, p.name, p.size, p.price, c.hsn, COALESCE((SELECT SUM(qty) FROM stock WHERE product_id=p.id),0) AS quantity, p.barcode
    FROM products p JOIN categories c ON c.id=p.category_id WHERE p.active ORDER BY c.name, p.name, p.size`);
  zip.file('products-for-import.csv', csv(products, ['category', 'name', 'size', 'price', 'hsn', 'quantity', 'barcode']));
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const id = crypto.randomBytes(16).toString('hex');
  for (const [k, v] of issued) if (v.until < Date.now()) issued.delete(k);
  issued.set(id, { admin: req.user.id, until: Date.now() + 15 * 60 * 1000 });
  await log(req, 'theme.backup', `${buffer.length} bytes`);
  res.set({ 'X-Backup-Id': id, 'Access-Control-Expose-Headers': 'X-Backup-Id', 'Content-Disposition': `attachment; filename="backup-${new Date().toISOString().slice(0, 10)}.zip"` })
    .type('application/zip').send(buffer);
});

// ---- change the theme ----
const ALL = [...require('fs').readFileSync(require('path').join(__dirname, '../schema.sql'), 'utf8')
  .matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]).filter((t) => t !== 'brand');

router.post('/admin/change-theme', adminOnly, async (req, res) => {
  const b = req.body;
  if (b.confirm !== 'CHANGE THEME') fail('Type CHANGE THEME to confirm');
  await checkPassword(req, b.password);
  const backup = issued.get(b.backup);
  if (!backup || backup.admin !== req.user.id || backup.until < Date.now()) fail('Download the backup first. It is made again each time you press the button.', 409);
  if (!THEMES[b.theme]) fail('Choose a theme');
  const name = text(b.name, 'App name', { max: 40 });
  const title = text(b.title, 'Title', { max: 60 });
  let logo = null;
  if (b.logo) {
    if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b.logo) || b.logo.length > 150000) fail('The logo must be a small PNG, JPG or WebP picture');
    logo = b.logo;
  }
  await tx(async (c) => {
    const me = await one('SELECT * FROM users WHERE id=$1 FOR UPDATE', [req.user.id], c);
    await q(`TRUNCATE ${ALL.join(', ')}`, [], c);
    await q(`INSERT INTO users (id, name, username, password_hash, role, token_version, email) VALUES ($1,$2,$3,$4,'admin',$5,$6)`,
      [me.id, me.name, me.username, me.password_hash, me.token_version, me.email], c);
    await q(`INSERT INTO brand (id, name, title, theme, logo, updated_at) VALUES (1,$1,$2,$3,$4,now())
      ON CONFLICT (id) DO UPDATE SET name=$1, title=$2, theme=$3, logo=$4, updated_at=now()`, [name, title, b.theme, logo], c);
  });
  issued.delete(b.backup);
  console.log(`Theme changed to "${b.theme}" (${name}) by admin "${req.user.username}"; all data cleared after backup`);
  res.json({ ok: true });
});

// ---- restore a backup zip ----
const restoreUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 40 * 1024 * 1024, files: 1 } });
const fromCsv = (text) => new Promise((ok, bad) => {
  const rows = [];
  parseString(text.replace(/^\uFEFF/, ''), { headers: true, ignoreEmpty: true, trim: false })
    .on('error', bad).on('data', (r) => rows.push(r)).on('end', () => ok(rows));
});

router.post('/admin/restore-backup', adminOnly, restoreUpload.single('file'), async (req, res) => {
  const b = req.body;
  if (!req.file) fail('Choose a backup file');
  if (b.confirm !== 'RESTORE') fail('Type RESTORE to confirm');
  await checkPassword(req, b.password);
  const safety = issued.get(b.backup);
  if (!safety || safety.admin !== req.user.id || safety.until < Date.now()) fail('The backup of your current data was not made. Try again.', 409);
  let zip;
  try { zip = await JSZip.loadAsync(req.file.buffer); } catch { fail('This is not a zip file'); }
  for (const must of ['users.csv', 'shops.csv', 'products.csv', 'bills.csv']) if (!zip.file(must)) fail(`This is not a backup made by this app (${must} is missing)`);
  const data = {};
  try { for (const t of TABLES) data[t] = zip.file(`${t}.csv`) ? await fromCsv(await zip.file(`${t}.csv`).async('string')) : []; }
  catch (e) { fail(`A file in the backup could not be read: ${e.message}`); }
  const unquote = (v) => (typeof v === 'string' ? v.replace(/^'([=+\-@\t\r])/, '$1') : v);
  const counts = await tx(async (c) => {
    const me = await one('SELECT * FROM users WHERE id=$1 FOR UPDATE', [req.user.id], c);
    const oldAdmins = data.users.filter((u) => u.role === 'admin').map((u) => u.id);
    if (data.users.some((u) => u.role !== 'admin' && Number(u.id) === me.id)) fail('This backup has a user with the same ID number as the current admin. Restore it into a fresh copy instead.', 409);
    data.users = data.users.filter((u) => u.role !== 'admin'); // the admin account stays as it is
    const refs = await q(`SELECT conrelid::regclass::text AS t, a.attname AS col FROM pg_constraint k
      JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=ANY(k.conkey) WHERE k.contype='f' AND k.confrelid='users'::regclass`, [], c);
    const types = Object.fromEntries((await q(`SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema=current_schema()`, [], c))
      .map((r) => [`${r.table_name}.${r.column_name}`, r.data_type]));
    await q(`TRUNCATE ${ALL.join(', ')}`, [], c);
    const out = {};
    for (const t of TABLES) {
      let rows = data[t];
      if (t === 'users') {
        await q('INSERT INTO users SELECT * FROM json_populate_record(null::users, $1::json)', [JSON.stringify(me)], c);
      }
      const mine = refs.filter((r) => r.t === t).map((r) => r.col);
      rows = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => {
        let x = unquote(v);
        if (x === '' && !['text', 'character varying'].includes(types[`${t}.${k}`])) x = null;
        if (mine.includes(k) && oldAdmins.includes(x)) x = String(me.id);
        return [k, x];
      })));
      const known = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => types[`${t}.${k}`])));
      for (let i = 0; i < known.length; i += 500) await q(`INSERT INTO ${t} SELECT * FROM json_populate_recordset(null::${t}, $1::json)`, [JSON.stringify(known.slice(i, i + 500))], c);
      out[t] = known.length;
      if (types[`${t}.id`] === 'integer') {
        const seq = (await one(`SELECT pg_get_serial_sequence('${t}','id') AS s`, [], c)).s;
        if (seq) await q(`SELECT setval($1, GREATEST((SELECT COALESCE(MAX(id),1) FROM ${t}), (SELECT last_value FROM ${seq})))`, [seq], c);
      }
    }
    return out;
  });
  issued.delete(b.backup);
  console.log(`Backup restored by admin "${req.user.username}"`);
  res.json({ ok: true, counts });
});

// ---- import products from a CSV file ----
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });
const ALIAS = { category: ['category', 'group', 'genre'], name: ['name', 'product', 'product name', 'title', 'book'], size: ['size', 'edition', 'author'], price: ['price', 'mrp', 'amount'],
  hsn: ['hsn', 'hsn code'], quantity: ['quantity', 'qty', 'stock', 'units'], barcode: ['barcode', 'isbn'] };

const readCsv = (buffer) => new Promise((ok, bad) => {
  const rows = [];
  parseString(buffer.toString('utf8').replace(/^﻿/, ''), { headers: (h) => h.map((x) => String(x).trim().toLowerCase()), ignoreEmpty: true, trim: true })
    .on('error', (e) => bad(e)).on('data', (r) => rows.push(r)).on('end', () => ok(rows));
});

router.post('/import/products', allow('main_storage'), upload.single('file'), async (req, res) => {
  if (!req.file) fail('Choose a CSV file');
  let rows;
  try { rows = await readCsv(req.file.buffer); } catch { fail('This file could not be read as CSV'); }
  if (!rows.length) fail('The file has no rows');
  if (rows.length > 2000) fail('Import at most 2000 rows at a time');
  const pick = (r, key) => { for (const a of ALIAS[key]) if (r[a] !== undefined) return String(r[a]).trim(); return ''; };
  const errors = [];
  const items = rows.map((r, i) => {
    const line = i + 2;
    const o = { line, category: pick(r, 'category'), name: pick(r, 'name'), size: pick(r, 'size'), hsn: pick(r, 'hsn').slice(0, 8), barcode: pick(r, 'barcode').replace(/[^0-9A-Za-z-]/g, '').slice(0, 32) };
    const price = Number(pick(r, 'price').replace(/[₹,\s]/g, '')); const qty = pick(r, 'quantity') === '' ? 0 : Number(pick(r, 'quantity'));
    if (!o.category || o.category.length > 60) errors.push(`Row ${line}: category is missing or too long`);
    if (!o.name || o.name.length > 80) errors.push(`Row ${line}: name is missing or too long`);
    if (o.size.length > 20) errors.push(`Row ${line}: edition/size is too long (20 letters at most)`);
    if (!(price >= 1) || price > 10000000) errors.push(`Row ${line}: price must be 1 or more`);
    if (!Number.isInteger(qty) || qty < 0 || qty > 1000000) errors.push(`Row ${line}: quantity must be a whole number`);
    return { ...o, price: Math.round(price * 100) / 100, qty };
  });
  if (errors.length) fail(`Nothing was imported. ${errors.slice(0, 8).join('; ')}${errors.length > 8 ? `; and ${errors.length - 8} more` : ''}`);
  const seen = new Set();
  for (const o of items) {
    const key = [o.category, o.name, o.size].map((x) => x.toLowerCase()).join('|');
    if (seen.has(key)) errors.push(`Row ${o.line}: ${o.name} ${o.size} is listed twice`);
    seen.add(key);
  }
  if (errors.length) fail(`Nothing was imported. ${errors.slice(0, 8).join('; ')}`);
  const result = await tx(async (c) => {
    const done = { added: 0, updated: 0, stocked: 0 };
    const shopId = await S.oneShop(c);
    const place = shopId ? ['storage', shopId] : ['main', 0];
    for (const o of items) {
      let cat = await one('SELECT id FROM categories WHERE lower(name)=lower($1) AND active', [o.category], c);
      cat ??= await one('INSERT INTO categories (name, hsn) VALUES ($1,$2) RETURNING id', [o.category, o.hsn], c);
      let p = await one('SELECT id FROM products WHERE category_id=$1 AND lower(name)=lower($2) AND lower(size)=lower($3) AND active', [cat.id, o.name, o.size], c);
      if (p) { await q('UPDATE products SET price=$1 WHERE id=$2', [o.price, p.id], c); done.updated++; }
      else {
        if (o.barcode && await one('SELECT 1 FROM products WHERE barcode=$1 AND active', [o.barcode], c)) fail(`Row ${o.line}: another product already uses barcode ${o.barcode}`, 409);
        p = await one('INSERT INTO products (category_id, name, size, price, barcode) VALUES ($1,$2,$3,$4,$5) RETURNING id', [cat.id, o.name, o.size, o.price, o.barcode], c);
        if (!o.barcode) await q('UPDATE products SET barcode=$1 WHERE id=$2', [ean13(p.id), p.id], c);
        done.added++;
      }
      if (o.qty > 0) {
        await S.lock(c, [place]);
        await S.change(c, ...place, p.id, o.qty);
        await S.record(c, { productId: p.id, qty: o.qty, kind: 'receive', to: place, note: 'CSV import', userId: req.user.id });
        done.stocked++;
      }
    }
    await log(req, 'import.products', `${done.added} added, ${done.updated} updated`, req.user.id, c);
    return done;
  });
  res.status(201).json(result);
});

module.exports = Object.assign(router, exports);
