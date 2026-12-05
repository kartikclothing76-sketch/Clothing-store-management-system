CREATE TABLE IF NOT EXISTS shops (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  gstin TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','owner','shopkeeper','shop_storage','main_storage')),
  shop_id INT REFERENCES shops(id),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  token_version INT NOT NULL DEFAULT 0
);
-- From this moment the user cannot use the app, until an admin unlocks.
-- Only users who still exist need different usernames; a removed user's name can be used again.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_username_key;
CREATE UNIQUE INDEX IF NOT EXISTS users_username ON users (username) WHERE active;
ALTER TABLE users ADD COLUMN IF NOT EXISTS lock_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_hash TEXT NOT NULL DEFAULT '';
-- Wrong password / PIN tries per username, kept here so a server restart does not reset them.
CREATE TABLE IF NOT EXISTS login_failures (
  username TEXT PRIMARY KEY,
  count INT NOT NULL,
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  hsn TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE UNIQUE INDEX IF NOT EXISTS categories_name ON categories (lower(name)) WHERE active;
CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  category_id INT NOT NULL REFERENCES categories(id),
  name TEXT NOT NULL,
  size TEXT NOT NULL DEFAULT '',
  price NUMERIC(10,2) NOT NULL CHECK (price > 0),
  active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE UNIQUE INDEX IF NOT EXISTS products_name ON products (category_id, lower(name), lower(size)) WHERE active;
-- Small product picture shown on the billing and stock screens.
CREATE TABLE IF NOT EXISTS product_photos (
  product_id INT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  data BYTEA NOT NULL,
  version BIGINT NOT NULL
);
-- shop_id is 0 for the main storage
CREATE TABLE IF NOT EXISTS stock (
  location TEXT NOT NULL CHECK (location IN ('main','storage','shop')),
  shop_id INT NOT NULL,
  product_id INT NOT NULL REFERENCES products(id),
  qty INT NOT NULL CHECK (qty >= 0),
  PRIMARY KEY (location, shop_id, product_id)
);
CREATE TABLE IF NOT EXISTS movements (
  id SERIAL PRIMARY KEY,
  product_id INT NOT NULL REFERENCES products(id),
  qty INT NOT NULL,
  kind TEXT NOT NULL,
  from_location TEXT, from_shop INT,
  to_location TEXT, to_shop INT,
  note TEXT NOT NULL DEFAULT '',
  user_id INT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS requests (
  id SERIAL PRIMARY KEY,
  shop_id INT NOT NULL REFERENCES shops(id),
  product_id INT NOT NULL REFERENCES products(id),
  qty INT NOT NULL CHECK (qty > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','rejected')),
  sent_qty INT NOT NULL DEFAULT 0,
  created_by INT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS alerts (
  id SERIAL PRIMARY KEY,
  location TEXT NOT NULL,
  shop_id INT NOT NULL REFERENCES shops(id),
  category_id INT NOT NULL REFERENCES categories(id),
  qty INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS alerts_open ON alerts (location, shop_id, category_id) WHERE resolved_at IS NULL;
CREATE TABLE IF NOT EXISTS bill_counters (
  shop_id INT NOT NULL, fy TEXT NOT NULL, last_no INT NOT NULL,
  PRIMARY KEY (shop_id, fy)
);
CREATE TABLE IF NOT EXISTS bills (
  id SERIAL PRIMARY KEY,
  bill_no TEXT NOT NULL UNIQUE,
  shop_id INT NOT NULL REFERENCES shops(id),
  shop_name TEXT NOT NULL, shop_address TEXT NOT NULL, shop_phone TEXT NOT NULL, shop_gstin TEXT NOT NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  payment_mode TEXT NOT NULL,
  discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
  discount NUMERIC(12,2) NOT NULL,
  taxable NUMERIC(12,2) NOT NULL,
  cgst NUMERIC(12,2) NOT NULL,
  sgst NUMERIC(12,2) NOT NULL,
  total NUMERIC(12,2) NOT NULL,
  created_by INT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bills_shop_date ON bills (shop_id, created_at);
CREATE TABLE IF NOT EXISTS bill_items (
  id SERIAL PRIMARY KEY,
  bill_id INT NOT NULL REFERENCES bills(id),
  product_id INT NOT NULL REFERENCES products(id),
  name TEXT NOT NULL, category TEXT NOT NULL, hsn TEXT NOT NULL,
  qty INT NOT NULL, price NUMERIC(10,2) NOT NULL, gst_rate INT NOT NULL,
  discount NUMERIC(12,2) NOT NULL, taxable NUMERIC(12,2) NOT NULL,
  cgst NUMERIC(12,2) NOT NULL, sgst NUMERIC(12,2) NOT NULL, total NUMERIC(12,2) NOT NULL
);
CREATE TABLE IF NOT EXISTS employees (
  id SERIAL PRIMARY KEY,
  shop_id INT NOT NULL REFERENCES shops(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  designation TEXT NOT NULL DEFAULT '',
  salary NUMERIC(10,2) NOT NULL CHECK (salary >= 0),
  paid_leaves INT NOT NULL DEFAULT 2 CHECK (paid_leaves BETWEEN 0 AND 31),
  join_date DATE NOT NULL,
  left_date DATE
);
CREATE UNIQUE INDEX IF NOT EXISTS employees_code ON employees (shop_id, lower(code));
CREATE TABLE IF NOT EXISTS leaves (
  id SERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id),
  from_date DATE NOT NULL,
  to_date DATE NOT NULL CHECK (to_date >= from_date),
  reason TEXT NOT NULL DEFAULT '',
  created_by INT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS salary_payments (
  employee_id INT NOT NULL REFERENCES employees(id),
  month TEXT NOT NULL,
  slip JSONB NOT NULL,
  paid_by INT NOT NULL REFERENCES users(id),
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, month)
);
CREATE TABLE IF NOT EXISTS logs (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id),
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---- Version 2: returns, cancellation, IGST, barcodes, email alerts, PF/ESI, half days ----
-- Written so it is safe to run again on a database that already has data.
ALTER TABLE bills ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled'));
ALTER TABLE bills ADD COLUMN IF NOT EXISTS cancel_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE bills ADD COLUMN IF NOT EXISTS cancelled_by INT REFERENCES users(id);
ALTER TABLE bills ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
-- Empty supply_state means a sale within the shop's own state (CGST + SGST).
ALTER TABLE bills ADD COLUMN IF NOT EXISTS supply_state TEXT NOT NULL DEFAULT '';
ALTER TABLE bills ADD COLUMN IF NOT EXISTS delivery_address TEXT NOT NULL DEFAULT '';
ALTER TABLE bills ADD COLUMN IF NOT EXISTS igst NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE bill_items ADD COLUMN IF NOT EXISTS igst NUMERIC(12,2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS credit_counters (
  shop_id INT NOT NULL, fy TEXT NOT NULL, last_no INT NOT NULL,
  PRIMARY KEY (shop_id, fy)
);
CREATE TABLE IF NOT EXISTS returns (
  id SERIAL PRIMARY KEY,
  credit_no TEXT NOT NULL UNIQUE,
  bill_id INT NOT NULL REFERENCES bills(id),
  shop_id INT NOT NULL REFERENCES shops(id),
  reason TEXT NOT NULL,
  refund_mode TEXT NOT NULL,
  taxable NUMERIC(12,2) NOT NULL, cgst NUMERIC(12,2) NOT NULL, sgst NUMERIC(12,2) NOT NULL, igst NUMERIC(12,2) NOT NULL,
  discount NUMERIC(12,2) NOT NULL, total NUMERIC(12,2) NOT NULL,
  created_by INT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS return_items (
  id SERIAL PRIMARY KEY,
  return_id INT NOT NULL REFERENCES returns(id),
  bill_item_id INT NOT NULL REFERENCES bill_items(id),
  qty INT NOT NULL CHECK (qty > 0),
  restocked BOOLEAN NOT NULL,
  taxable NUMERIC(12,2) NOT NULL, cgst NUMERIC(12,2) NOT NULL, sgst NUMERIC(12,2) NOT NULL, igst NUMERIC(12,2) NOT NULL,
  discount NUMERIC(12,2) NOT NULL, total NUMERIC(12,2) NOT NULL
);

-- One place that defines "sales": live bills count as plus, credit notes as minus.
CREATE OR REPLACE VIEW sales_entries AS
  SELECT shop_id, created_at, total, taxable, cgst, sgst, igst, discount, 1 AS is_bill, customer_phone
    FROM bills WHERE status='active'
  UNION ALL
  SELECT shop_id, created_at, -total, -taxable, -cgst, -sgst, -igst, -discount, 0, ''
    FROM returns;
CREATE OR REPLACE VIEW sales_lines AS
  SELECT b.shop_id, b.created_at, i.product_id, i.name, i.category, i.qty, i.total
    FROM bill_items i JOIN bills b ON b.id=i.bill_id WHERE b.status='active'
  UNION ALL
  SELECT r.shop_id, r.created_at, i.product_id, i.name, i.category, -ri.qty, -ri.total
    FROM return_items ri JOIN returns r ON r.id=ri.return_id JOIN bill_items i ON i.id=ri.bill_item_id;

ALTER TABLE products ADD COLUMN IF NOT EXISTS barcode TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS products_barcode ON products (barcode) WHERE active AND barcode<>'';

ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT NOT NULL DEFAULT '';
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS emailed_at TIMESTAMPTZ;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS email_attempts INT NOT NULL DEFAULT 0;

ALTER TABLE employees ADD COLUMN IF NOT EXISTS basic NUMERIC(10,2);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS pf BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS eps BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS esi BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE leaves ADD COLUMN IF NOT EXISTS half_day BOOLEAN NOT NULL DEFAULT FALSE;

-- Indexes for the lists and reports that grow with use.
CREATE INDEX IF NOT EXISTS bills_date ON bills (created_at);
CREATE INDEX IF NOT EXISTS bill_items_bill ON bill_items (bill_id);
CREATE INDEX IF NOT EXISTS returns_bill ON returns (bill_id);
CREATE INDEX IF NOT EXISTS returns_shop_date ON returns (shop_id, created_at);
CREATE INDEX IF NOT EXISTS return_items_return ON return_items (return_id);
CREATE INDEX IF NOT EXISTS return_items_item ON return_items (bill_item_id);
CREATE INDEX IF NOT EXISTS movements_date ON movements (created_at);

-- ---- Daily cash counter ----
-- Cash is counted from the day this was added (or the day the shop was added).
ALTER TABLE shops ADD COLUMN IF NOT EXISTS cash_since TIMESTAMPTZ NOT NULL DEFAULT date_trunc('day', now());
-- add: cash put in (not a sale); take: cash removed at day end; expense: paid out of the counter;
-- kept: cash of sales whose bills the admin deleted, so the counter does not change.
CREATE TABLE IF NOT EXISTS cash_entries (
  id SERIAL PRIMARY KEY,
  shop_id INT NOT NULL REFERENCES shops(id),
  kind TEXT NOT NULL CHECK (kind IN ('add','take','expense','kept')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount <> 0),
  note TEXT NOT NULL DEFAULT '',
  created_by INT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cash_entries_shop_date ON cash_entries (shop_id, created_at);
-- Every change to the cash in a counter. Money in is plus, money out is minus.
CREATE OR REPLACE VIEW cash_lines AS
  SELECT shop_id, created_at, 'sale' AS kind, total AS amount, bill_no AS note, created_by AS user_id FROM bills WHERE payment_mode='Cash'
  UNION ALL
  SELECT shop_id, cancelled_at, 'cancel', -total, bill_no, cancelled_by FROM bills WHERE payment_mode='Cash' AND status='cancelled'
  UNION ALL
  SELECT shop_id, created_at, 'refund', -total, credit_no, created_by FROM returns WHERE refund_mode='Cash'
  UNION ALL
  SELECT shop_id, created_at, kind, CASE WHEN kind IN ('take','expense') THEN -amount ELSE amount END, note, created_by FROM cash_entries;

-- Which monthly / yearly data files have been emailed, so each is sent once.
CREATE TABLE IF NOT EXISTS report_mail (
  key TEXT PRIMARY KEY,
  attempts INT NOT NULL DEFAULT 0,
  tried_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ
);

-- ---- Combos: several products sold together for one price. Stock is always kept per product. ----
CREATE TABLE IF NOT EXISTS combos (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  price NUMERIC(10,2) NOT NULL CHECK (price > 0),
  active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE UNIQUE INDEX IF NOT EXISTS combos_name ON combos (lower(name)) WHERE active;
CREATE TABLE IF NOT EXISTS combo_items (
  combo_id INT NOT NULL REFERENCES combos(id) ON DELETE CASCADE,
  product_id INT NOT NULL REFERENCES products(id),
  qty INT NOT NULL CHECK (qty > 0),
  PRIMARY KEY (combo_id, product_id)
);
-- The combo a bill line was sold in, if any.
ALTER TABLE bill_items ADD COLUMN IF NOT EXISTS combo TEXT NOT NULL DEFAULT '';

-- The name, title, logo and look of the app. One row; the admin can change it.
CREATE TABLE IF NOT EXISTS brand (
  id INT PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  title TEXT NOT NULL,
  theme TEXT NOT NULL CHECK (theme IN ('clothing','books')),
  logo TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
