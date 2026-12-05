import { useBrand } from '../brand';
import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Boxes, Download, Ellipsis, LayoutGrid, Package, PackageX, Search, TriangleAlert } from 'lucide-react';
import { api, qs } from '../api';
import rail from '../assets/rail.jpg';
import { ProductImage } from '../product';
import { ExportButton } from '../download';
import { Fit, Form, Modal, DangerModal, ShopPicker, Table, dateTime, isBoss, rupees, today, useApp, useData, useShop } from '../ui';
import './inventory.css';

const PLACES = { main: 'Main storage', storage: 'Shop storage', shop: 'Shop floor' };
const STATUS = { in: ['In Stock', 'green'], low: ['Low Stock', 'amber'], out: ['Out of Stock', 'red'] };
const FILTERS = [['', 'All Products'], ['in', 'In Stock'], ['low', 'Low Stock'], ['out', 'Out Of Stock']];
const PAGE = 10;

export default function Stock() {
  const brand = useBrand();
  const { user, shops } = useApp();
  // With one shop there is no separate main storage: its goods are in the shop storage.
  const single = user.storekeeper || (isBoss(user) && shops.length === 1);
  const tabs = isBoss(user) ? (single ? ['storage', 'shop'] : ['main', 'storage', 'shop'])
    : user.role === 'main_storage' ? ['main', 'storage'] : user.storekeeper ? ['storage', 'shop'] : ['shop', 'storage'];
  const [chosen, setPlace] = useState('');
  const place = tabs.includes(chosen) ? chosen : tabs[0];
  const [shop, setShop] = useShop();
  useEffect(() => { if (single && !shop && shops.length === 1) setShop(String(shops[0].id)); }, [single, shop, shops]);
  const ready = place === 'main' || shop;
  return (
    <div className="inventory">
      <header className="inv-head">
        <div><h1>Inventory Management</h1><p>Monitor stock levels and manage product inventory.</p></div>
        <span className="script">Manage<br />Your Stock</span>
        <img src={rail} alt="" className="deco" />
      </header>
      <div className="bar">
        <div className="tabs">{tabs.map((t) => <button key={t} className={t === place ? 'on' : ''} onClick={() => setPlace(t)}>{PLACES[t]}</button>)}</div>
        {place !== 'main' && <ShopPicker value={shop} onChange={setShop} />}
      </div>
      {ready ? <Place key={`${place}-${shop}`} place={place} single={single} shop={place === 'main' ? '' : shop} /> : <p className="muted">Select a shop to see its stock.</p>}
    </div>
  );
}

function Stat({ icon: Icon, tone, label, value, note }) {
  return (
    <div className="inv-stat">
      <span className={`chip ${tone}`}><Icon size={24} /></span>
      <div><span>{label}</span><b>{value}</b><small>{note}</small></div>
    </div>
  );
}

/** Save the shown rows as a file that opens in Excel. */
function exportCsv(rows, name) {
  // A leading = + - @ would be run as a formula by spreadsheet programs.
  const cell = (v) => `"${String(v).replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
  const lines = [['Product', 'Size or edition', 'Category', 'Units', 'Price', 'Barcode', 'Status'],
    ...rows.map((r) => [r.name, r.size, r.category, r.qty, r.price, r.barcode, STATUS[r.status][0]])];
  const url = URL.createObjectURL(new Blob([`\ufeff${lines.map((l) => l.map(cell).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Pager({ page, pages, onPage }) {
  if (pages < 2) return null;
  const shown = [...new Set([1, page - 1, page, page + 1, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  return (
    <div className="pager">
      <button type="button" className="ghost" disabled={page === 1} onClick={() => onPage(page - 1)}><ArrowLeft size={16} /> Previous</button>
      <div>
        {shown.map((n, i) => (
          <span key={n}>
            {i > 0 && n - shown[i - 1] > 1 && <em>…</em>}
            <button type="button" aria-current={n === page ? 'page' : undefined} className={n === page ? 'on' : ''} onClick={() => onPage(n)}>{n}</button>
          </span>
        ))}
      </div>
      <button type="button" className="ghost" disabled={page === pages} onClick={() => onPage(page + 1)}>Next <ArrowRight size={16} /></button>
    </div>
  );
}

function Place({ place, shop, single }) {
  const brand = useBrand();
  const { user, shops, toast } = useApp();
  const query = qs({ location: place, shop_id: shop });
  const stock = useData(`/stock${query}`);
  const history = useData(`/stock/history${query}`);
  const [action, setAction] = useState(null);
  const [menu, setMenu] = useState(null);
  const [clearing, setClearing] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(1);
  const boss = isBoss(user);

  const can = {
    // With one shop the supplier's goods are received straight into the shop storage.
    receive: single ? place === 'storage' && (boss || user.storekeeper) : place === 'main' && (boss || user.role === 'main_storage'),
    send: (place === 'main' && (boss || user.role === 'main_storage')) || (place === 'storage' && (boss || user.role === 'shop_storage')),
    adjust: boss || (place === 'main' && user.role === 'main_storage') || (place === 'storage' && user.role === 'shop_storage'),
    request: place === 'shop' && (boss || user.role === 'shopkeeper'),
  };
  const done = (message) => { setAction(null); stock.reload(); history.reload(); toast(message); };

  // Low stock is judged per category: shop floor below 10 pieces, shop storage below 100.
  const limit = place === 'shop' ? 10 : place === 'storage' ? 100 : 0;
  const totals = new Map();
  for (const r of stock.data || []) totals.set(r.category, (totals.get(r.category) || 0) + r.qty);
  const all = (stock.data || []).map((r) => ({ ...r, total: totals.get(r.category), status: !r.qty ? 'out' : limit && totals.get(r.category) < limit ? 'low' : 'in' }));
  const lowCategories = [...totals].filter(([, n]) => limit && n < limit);
  const top = [...totals].sort((a, b) => b[1] - a[1])[0];
  const most = Math.max(1, ...all.map((r) => r.qty));
  const rows = all.filter((r) => (!filter || r.status === filter) && (!category || r.category === category)
    && `${r.name} ${r.size} ${r.category} ${r.barcode}`.toLowerCase().includes(search.trim().toLowerCase()));
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const current = Math.min(page, pages);
  const pick = (set) => (value) => { set(value); setPage(1); };
  const loaded = Boolean(stock.data);

  const forms = {
    receive: (p) => ({
      title: 'Add stock from supplier',
      fields: [{ name: 'qty', label: 'Quantity', type: 'number', min: 1, required: true }, { name: 'note', label: 'Supplier / invoice note' }],
      save: (v) => api.post('/stock/receive', { ...v, product_id: p.product_id }),
    }),
    send: (p) => ({
      title: place === 'main' ? 'Send to a shop storage' : 'Send to shop floor',
      fields: [
        ...(place === 'main' ? [{ name: 'shop_id', label: 'Shop storage', required: true, options: shops.map((s) => [s.id, s.name]) }] : []),
        { name: 'qty', label: `Quantity (${p.qty} available)`, type: 'number', min: 1, max: p.qty, required: true },
        { name: 'note', label: 'Note' },
      ],
      save: (v) => api.post('/stock/transfer', { shop_id: shop, ...v, product_id: p.product_id, to: place === 'main' ? 'storage' : 'shop' }),
    }),
    adjust: (p) => ({
      title: 'Correct stock',
      fields: [{ name: 'delta', label: 'Change (use minus to reduce)', type: 'number', required: true }, { name: 'note', label: 'Reason (damage, recount…)', required: true }],
      save: (v) => api.post('/stock/adjust', { ...v, product_id: p.product_id, location: place, shop_id: shop }),
    }),
    request: (p) => ({
      title: 'Request stock from shop storage',
      fields: [{ name: 'qty', label: 'Quantity', type: 'number', min: 1, required: true }],
      save: (v) => api.post('/requests', { ...v, product_id: p.product_id, shop_id: shop }),
    }),
  };
  const form = action && forms[action.type](action.product);
  const choices = [['receive', 'Add stock'], ['send', 'Send'], ['request', 'Request'], ['adjust', 'Correct']].filter(([k]) => can[k]);

  return (
    <>
      <div className="inv-stats">
        <Stat icon={Package} tone="orange" label="Total Products" value={loaded ? all.length : '–'} note={`${all.reduce((t, r) => t + r.qty, 0).toLocaleString('en-IN')} pieces`} />
        <Stat icon={Boxes} tone="blue" label="Low Stock Categories" value={loaded ? lowCategories.length : '–'}
          note={!limit ? 'No minimum at main storage' : lowCategories.length ? lowCategories.map(([c, n]) => `${c} (${n})`).join(', ') : `All at ${limit} or more`} />
        <Stat icon={TriangleAlert} tone="purple" label="Out Of Stock" value={loaded ? all.filter((r) => r.status === 'out').length : '–'} note="products with 0 units" />
        <Stat icon={LayoutGrid} tone="green" label="Top Category" value={top ? top[1].toLocaleString('en-IN') : '–'} note={top ? top[0] : 'No stock yet'} />
      </div>

      <section>
        <div className="head">
          <Package size={22} className="accent" /><h2>Product Inventory</h2>
          <button type="button" className="export" disabled={!rows.length} onClick={() => exportCsv(rows, `stock-${place}-${today()}.csv`)}><Download size={17} /> Export</button>
        </div>
        <div className="inv-tools">
          <div className="chips" role="group" aria-label="Stock status">
            {FILTERS.map(([key, label]) => <button type="button" key={key} aria-pressed={filter === key} className={filter === key ? 'on' : ''} onClick={() => pick(setFilter)(key)}>{label}</button>)}
          </div>
          <div className="inv-search"><Search size={18} /><input aria-label="Search products" placeholder="Search products…" value={search} onChange={(e) => pick(setSearch)(e.target.value)} /></div>
          <select aria-label="Category" value={category} onChange={(e) => pick(setCategory)(e.target.value)}>
            <option value="">All categories</option>
            {[...totals.keys()].map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>
        {stock.error && <p className="error">{stock.error}</p>}
        <Fit>
          <table className="inv-table">
            <thead><tr><th>Product Name</th><th>Category</th><th>Stock Level</th><th>Amount</th><th>Barcode</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>
              {rows.slice((current - 1) * PAGE, current * PAGE).map((r) => (
                <tr key={r.product_id}>
                  <td><span className="who-product"><span className="thumb"><ProductImage product={r} size={22} /></span><span><b>{r.name}</b>{r.size && <small>{brand.size} {r.size}</small>}</span></span></td>
                  <td>{r.category}</td>
                  <td>
                    <div className="level">
                      <span><b>{r.qty} units</b>{limit > 0 && <small title={`${r.category} has ${r.total} pieces in all`}>Min: {limit}</small>}</span>
                      <i><i className={r.status} style={{ width: `${(r.qty / most) * 100}%` }} /></i>
                    </div>
                  </td>
                  <td>{rupees(r.price)}</td>
                  <td><code>{r.barcode}</code></td>
                  <td><span className={`inv-status ${STATUS[r.status][1]}`}>{STATUS[r.status][0]}</span></td>
                  <td>{choices.length > 0 && <button type="button" className="more" aria-label={`Actions for ${r.name} ${r.size}`} onClick={() => setMenu(r)}><Ellipsis size={20} /></button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Fit>
        {!loaded && !stock.error && <p className="muted">Loading…</p>}
        {loaded && !rows.length && (
          <p className="muted"><PackageX size={18} /> {all.length ? 'No products match.' : 'No products. Add them under Categories & products.'}</p>
        )}
        {limit > 0 && <p className="muted small">The minimum of {limit} is counted per category, adding up all its products.</p>}
        <Pager page={current} pages={pages} onPage={setPage} />
      </section>

      <section>
        <div className="bar">
          <h2>Recent movements</h2>
          <ExportButton url={`/export/movements${query}`} />
          {user.role === 'admin' && <button className="ghost danger" onClick={() => setClearing(true)}>Clear all movements</button>}
        </div>
        <Table rows={history.data} error={history.error} columns={[
          ['Date', (m) => dateTime(m.created_at)], ['Item', (m) => `${m.name} ${m.size}`], ['Type', 'kind'],
          ['Change', (m) => (m.change > 0 ? `+${m.change}` : m.change)], ['By', 'user_name'], ['Note', 'note'],
        ]} />
      </section>
      {clearing && (
        <DangerModal title="Clear all stock movements" action="Yes, clear all movements" onClose={() => setClearing(false)}
          onConfirm={async () => { const r = await api.post('/admin/clear-movements', { confirm: 'DELETE' }); setClearing(false); history.reload(); toast(`${r.deleted} movements cleared`); }}>
          <p>This permanently deletes the movement history of <b>all shops and all storage places</b>. Stock quantities do not change. It cannot be undone.</p>
        </DangerModal>
      )}
      {menu && (
        <Modal title={`${menu.name} ${menu.size}`} onClose={() => setMenu(null)}>
          <p className="muted">{menu.qty} units in {PLACES[place].toLowerCase()}</p>
          <div className="actions">
            {choices.map(([type, label]) => (
              <button type="button" key={type} className={type === 'adjust' ? 'ghost' : ''} disabled={type === 'send' && !menu.qty}
                onClick={() => { setAction({ type, product: menu }); setMenu(null); }}>{label}</button>
            ))}
          </div>
        </Modal>
      )}
      {form && (
        <Modal title={`${form.title}: ${action.product.name} ${action.product.size}`} onClose={() => setAction(null)}>
          <Form fields={form.fields} onSubmit={async (v) => { await form.save(v); done(action.type === 'request' ? 'Request sent' : 'Stock updated'); }} />
        </Modal>
      )}
    </>
  );
}
