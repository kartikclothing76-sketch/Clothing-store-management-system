# Clothing Store Management System

React + Node.js (Express) + PostgreSQL.

## Run it on your computer
You need Node.js 22 or newer and PostgreSQL 14 or newer.

1. Create an empty database named `clothing_store`.
2. Copy `server/.env.example` to `server/.env`; set `DATABASE_URL`, `JWT_SECRET` (32+ characters) and `ADMIN_PASSWORD` (8+).
3. In this folder:

       npm run install:all
       npm run build
       npm run setup      # tables + first admin
       npm start          # http://localhost:4000

**To try it with sample data**, run `npm run demo` *instead of* `npm run setup`, on an empty database.
It creates users `demo.admin`, `owner`, `shopkeeper`, `storage`, `mainstorage`, all with password `Demo@1234`.
Never use demo data on a live system.

**Development:** `npm start` in one terminal and `npm run dev --prefix client` in another.

**Docker (not yet tested):** put `DB_PASSWORD` (letters and numbers), `JWT_SECRET` and `ADMIN_PASSWORD`
in a `.env` file here, then `docker compose up --build`.

**Tests:** `TEST_DATABASE_URL=postgres://user:pass@localhost:5432/empty_db npm test --prefix server`

## Putting it online
See `DEPLOY.md` (GitHub, Render, Vercel).

## First-time order
Shops → Users → Categories → Products → Stock (Main storage: Add stock → Send) → Shop storage: Send → Billing.

## Who can do what
| Action | Admin | Owner | Shop keeper | Shop storage | Main storage |
|---|---|---|---|---|---|
| Shops, users, price changes, remove products | yes | yes | | | |
| System logs, see admin accounts | yes | | | | |
| Billing and sales reports | yes | yes | own shop | | |
| Employees, leave, salary | yes | yes | own shop | | |
| Add/remove categories | yes | yes | yes | | |
| Add products | yes | yes | | | yes |
| Receive supplier stock, send to shop storage | yes | yes | | | yes |
| Send shop storage to shop floor | yes | yes | | own shop | |
| Request stock | yes | yes | own shop | | |
| Correct stock (damage, recount) | all places | all places | | own storage | main |

## Business rules
- **Stock flow:** Supplier → Main storage → Shop storage → Shop floor. The sender is always reduced; stock never goes below zero.
- **Alerts** (per shop, per category, in-app, refreshed every 30 s): shop floor below 10 → shop storage manager;
  shop storage below 100 → main storage manager. They clear on restock. A category never stocked at a place raises no alert.
  Change the limits in `server/src/stock.js`.
- **GST:** prices include GST; 5% up to ₹2,500 taxable value per piece, 18% above; split into CGST + SGST
  (sales within the same state only, no IGST). Rates are in `server/src/billing.js`.
- **Bill numbers:** `S<shop>/<financial year>/<serial>`; credit notes `CN<shop>/<year>/<serial>`. Numbers are never reused.
- **Cancel:** same day only, with a reason, when nothing has been returned. All items go back to the shop floor.
- **Return:** any later date, full or part, with a credit note. Choose per item whether it goes back into stock. There is
  no shop return window; the app only warns after 30 November following the sale's financial year (CGST Act s.34 limit).
- **Reports** show net sales: cancelled bills excluded, returns subtracted on the day of the return.
- **IGST:** only when goods are delivered to another state. Sales handed over in the shop are CGST + SGST.
  A customer's GSTIN (business-to-business invoices) is not captured.
- **Barcodes:** every product has one (the maker's, or an in-store code). USB/Bluetooth scanners work as keyboards;
  camera scanning needs https or localhost.
- **Email alerts:** one email per new low stock alert, checked every 30 s, at most 5 attempts.
- **PF** (`server/src/payroll.js`): off until switched on per employee. 12% each on wages up to Rs 25,000
  (Rs 15,000 before 17 Sep 2026); employer share splits into 8.33% pension and the rest EPF; EDLI and admin 0.5% each.
  The monthly minimum admin charge, voluntary PF on higher wages and ECR files are not handled.
- **ESI:** 0.75% employee, 3.25% employer. You switch it on or off per employee; the slip warns above Rs 21,000.
  The higher limit for employees with disability is not modelled.
- **Wages for PF/ESI** are Basic + DA (at least half of salary), or the full salary if left blank, reduced for unpaid leave.
- **Half day:** counts as 0.5 leave.
- **Salary:** calendar-day basis. Leave above the monthly paid quota is deducted; unused leave does not carry forward.
  Joining and leaving months are pro-rated. "Mark paid" freezes the figures and locks that month's leave.
- **Removing** shops, categories, products, users or employees keeps history. Stock must be zero first for shops, categories and products.
- **Categories and products are shared by all shops**, so a shop keeper's category change applies everywhere.

## Not included
Professional tax and TDS, SMS alerts, B2B invoices with customer GSTIN, e-invoicing, return filing files.
PDF files show "Rs" instead of the rupee sign and cannot render Indian-language text (browser Print can).

## Before going live
Have your accountant check the GST invoice and credit note formats, tax rates and PF/ESI figures. Serve over HTTPS, set `TRUST_PROXY=1` behind a reverse proxy,
and schedule daily database backups (`pg_dump`).

## Look and images
Theme colours and layout are in `client/src/style.css`. The two clothing-rail photos in `client/src/assets/`
(`rail.jpg`, `promo.jpg`) were cropped from the design picture supplied for this project and are low resolution.
Replace them with your own photos (same file names), and make sure you have the right to use whatever you ship.
Dashboard "Phone customers" counts different customer phone numbers entered on bills.
