import { useBrand } from '../brand';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Banknote, CreditCard, Layers, LayoutGrid, Maximize, Minus, Plus, QrCode, ReceiptText, RotateCcw, Save, ScanLine, Search, ShoppingCart, Trash2, Wallet } from 'lucide-react';
import { api, qs } from '../api';
import { CameraScanner } from '../barcode';
import { CashDialog } from '../cash';
import { ProductImage, categoryIcon } from '../product';
import { ShopPicker, rupees, useAction, useData, useShop } from '../ui';
import './pos.css';

const PAYMENTS = [['Cash', Banknote, 'F8'], ['Card', CreditCard, 'F9'], ['UPI', QrCode, 'F10']];
const SHORTCUTS = [['Search item', 'F1'], ['Quantity', 'F2'], ['Discount', 'F3'], ['Remove last item', 'F4'], ['Cash', 'F8'], ['Card', 'F9'],
  ['UPI', 'F10'], ['Clear bill', 'Esc'], ['Save bill', 'Ctrl + S']];

export default function Billing() {
  const [shop, setShop] = useShop();
  const [expense, setExpense] = useState(false);
  return (
    <div className="pos">
      <header className="pos-head">
        <div>
          <h1>POS Checkout Terminal</h1>
          <p className={shop ? 'live' : ''}>{shop ? 'Terminal active for immediate sales.' : 'Select a shop to start billing.'}</p>
        </div>
        <ShopPicker value={shop} onChange={setShop} />
        {shop && <button type="button" className="ghost" onClick={() => setExpense(true)}><Wallet size={16} /> Misc expense</button>}
        {document.fullscreenEnabled && (
          <button type="button" className="fullscreen" aria-label="Full screen" title="Full screen"
            onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())}><Maximize size={18} /></button>
        )}
      </header>
      {shop && <Terminal key={shop} shop={shop} />}
      {expense && shop && <CashDialog kind="expense" shop={shop} onClose={() => setExpense(false)} />}
    </div>
  );
}

/** Same rounding as the server: whole paise, GST already inside the shelf price. */
function amounts(gross, qty, percent) {
  const discount = Math.round((gross * percent) / 100);
  const total = gross - discount;
  const rate = total / qty / 1.05 <= 250000 ? 5 : 18;
  const half = Math.round((total - (total * 100) / (100 + rate)) / 2);
  return { gross, discount, total, tax: half * 2 };
}
/** A combo's price is shared between its items by their shelf value, as on the server; GST is worked out per item. */
function parts(item, qty) {
  if (!item.combo_id) return [{ gross: Math.round(item.price * 100) * qty, qty }];
  const values = item.items.map((x) => Math.round(x.price * 100) * x.qty * qty);
  const price = Math.round(item.price * 100) * qty;
  const all = values.reduce((t, v) => t + v, 0);
  const shares = values.map((v) => Math.floor((v * price) / all));
  let left = price - shares.reduce((t, v) => t + v, 0);
  for (let i = 0; left > 0 && i < shares.length; i++, left--) shares[i] += 1;
  return item.items.map((x, i) => ({ gross: shares[i], qty: x.qty * qty }));
}

function Terminal({ shop }) {
  const brand = useBrand();
  const stock = useData(`/stock${qs({ location: 'shop', shop_id: shop })}`);
  const combos = useData('/combos');
  const states = useData('/states');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [cart, setCart] = useState({}); // item key -> quantity
  const [order, setOrder] = useState([]); // item keys, in the order added
  const empty = { customer_name: '', customer_phone: '', payment_mode: 'Cash', discount_percent: '', supply_state: '', delivery_address: '' };
  const [info, setInfo] = useState(empty);
  const [message, setMessage] = useState({ text: '', bad: false });
  const [saved, setSaved] = useState(null);
  const [camera, setCamera] = useState(false);
  const [run, busy] = useAction();
  const form = useRef(null);
  const searchBox = useRef(null);
  const discountBox = useRef(null);

  // Products and combos are sold the same way; each says which products it takes from the shop.
  const have = new Map((stock.data || []).map((p) => [p.product_id, p.qty]));
  const singles = (stock.data || []).map((p) => ({ ...p, key: String(p.product_id), uses: [[p.product_id, 1]] }));
  const sets = (stock.data ? combos.data || [] : []).map((c) => ({
    key: `c${c.id}`, combo_id: c.id, name: c.name, size: '', price: c.price, category: 'Combos', barcode: '', items: c.items,
    inside: c.items.map((x) => `${x.qty > 1 ? `${x.qty} × ` : ''}${x.name} ${x.size}`.trim()).join(' + '),
    uses: c.items.map((x) => [x.product_id, x.qty]),
  }));
  const all = [...sets, ...singles];
  const byKey = new Map(all.map((i) => [i.key, i]));
  /** How many of an item can be on the bill, given what the other lines already take. */
  const most = (item, lines = cart) => Math.max(0, Math.min(...item.uses.map(([id, n]) => {
    let taken = 0;
    for (const [key, qty] of Object.entries(lines)) {
      if (key !== item.key) for (const [other, m] of byKey.get(key)?.uses || []) if (other === id) taken += m * (Number(qty) || 0);
    }
    return Math.floor(((have.get(id) || 0) - taken) / n);
  })));

  const inStock = all.filter((i) => most(i, {}) > 0);
  const categories = [...new Set(inStock.map((p) => p.category))];
  const term = search.trim().toLowerCase();
  const matching = (list) => list.filter((p) => `${p.name} ${p.size} ${p.category} ${p.barcode} ${p.inside || ''}`.toLowerCase().includes(term));
  const products = matching(inStock).filter((p) => !category || p.category === category);
  const lines = order.map((key) => byKey.get(key)).filter((p) => p && cart[p.key] !== undefined);
  const percent = Math.min(90, Math.max(0, Number(info.discount_percent) || 0));
  const sums = lines.reduce((t, item) => {
    const qty = Number(cart[item.key]) || 0;
    if (!qty) return t;
    for (const part of parts(item, qty)) {
      const a = amounts(part.gross, part.qty, percent);
      t = { gross: t.gross + a.gross, discount: t.discount + a.discount, total: t.total + a.total, tax: t.tax + a.tax };
    }
    return t;
  }, { gross: 0, discount: 0, total: 0, tax: 0 });
  const pieces = lines.reduce((t, p) => t + (Number(cart[p.key]) || 0) * p.uses.reduce((n, [, m]) => n + m, 0), 0);

  const set = (k) => (e) => setInfo((i) => ({ ...i, [k]: e.target.value }));
  const setQty = (key, qty) => setCart((c) => ({ ...c, [key]: qty }));
  const remove = (key) => { setCart(({ [key]: _gone, ...rest }) => rest); setOrder((o) => o.filter((x) => x !== key)); };
  const clear = () => { setCart({}); setOrder([]); setMessage({ text: '', bad: false }); };

  const add = (item) => {
    const name = `${item.name} ${item.size}`.trim();
    setSaved(null);
    setOrder((o) => (o.includes(item.key) ? o : [...o, item.key]));
    setCart((current) => {
      const count = Number(current[item.key]) || 0;
      const limit = most(item, current);
      if (count >= limit) {
        setMessage({ text: limit ? `All ${limit} of ${name} are already on the bill` : `No more stock for ${name}`, bad: true });
        return current;
      }
      setMessage({ text: `Added ${name} (${count + 1})`, bad: false });
      return { ...current, [item.key]: count + 1 };
    });
  };
  const addByCode = (raw) => {
    const code = raw.trim();
    if (!code || !stock.data) return;
    const p = singles.find((x) => x.barcode === code);
    if (!p) return setMessage({ text: `No product has barcode ${code}`, bad: true });
    if (!p.qty) return setMessage({ text: `${p.name} ${p.size} is out of stock in the shop`, bad: true });
    add(p);
  };
  // Enter: an exact barcode (also what a scanner gun sends), else the only product that matches.
  const submitSearch = (e) => {
    e.preventDefault();
    if (!term || !stock.data) return;
    const byCode = singles.find((x) => x.barcode === search.trim());
    const found = matching(inStock);
    if (byCode) addByCode(search);
    else if (found.length === 1) add(found[0]);
    else return setMessage({ text: found.length ? 'More than one item matches. Tap the one you want.' : `Nothing in stock matches “${search.trim()}”`, bad: true });
    setSearch('');
  };

  // Saving keeps the cashier on this screen, ready for the next customer.
  const save = (e) => {
    e.preventDefault();
    if (!lines.length || busy) return;
    run(async () => {
      const bill = await api.post('/bills', {
        ...info, shop_id: shop,
        items: lines.filter((i) => !i.combo_id).map((i) => ({ product_id: i.product_id, qty: cart[i.key] })),
        combos: lines.filter((i) => i.combo_id).map((i) => ({ combo_id: i.combo_id, qty: cart[i.key] })),
      });
      clear();
      setInfo(empty);
      setSaved(bill);
      stock.reload();
      searchBox.current.focus();
    }, 'Bill saved').then((ok) => !ok && (stock.reload(), combos.reload()));
  };

  const keys = useRef(null);
  keys.current = (e) => {
    if (document.querySelector('.overlay')) return;
    const mode = PAYMENTS.find(([, , key]) => key === e.key);
    const last = lines.at(-1);
    let used = true;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') form.current.requestSubmit();
    else if (e.key === 'F1') searchBox.current.focus();
    else if (e.key === 'F2' && last) document.getElementById(`qty-${last.key}`).select();
    else if (e.key === 'F3') discountBox.current.focus();
    else if (e.key === 'F4' && last) remove(last.key);
    else if (mode) setInfo((i) => ({ ...i, payment_mode: mode[0] }));
    else if (e.key === 'Escape' && lines.length && !search) { if (window.confirm('Clear this bill?')) clear(); }
    else used = false;
    if (used) e.preventDefault();
  };
  useEffect(() => {
    const listen = (e) => keys.current(e);
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);

  return (
    <>
      <div className="pos-grid">
        <div className="pos-rail" role="group" aria-label="Categories">
          {['', ...categories].map((c) => {
            const Icon = c === 'Combos' ? Layers : c ? categoryIcon(c) : LayoutGrid;
            return (
              <button type="button" key={c} aria-pressed={category === c} className={category === c ? 'on' : ''} onClick={() => setCategory(c)}>
                <Icon size={22} strokeWidth={1.7} /><span>{c || 'All'}</span>
              </button>
            );
          })}
        </div>

        <div className="pos-products">
          <form className="pos-search" onSubmit={submitSearch}>
            <Search size={19} />
            <input ref={searchBox} autoFocus value={search} onChange={(e) => setSearch(e.target.value)}
              aria-label="Scan barcode or search" placeholder="Scan barcode or type name…" />
            <button type="button" onClick={() => setCamera(true)}><ScanLine size={18} /> Scan</button>
          </form>
          {message.text && <p className={message.bad ? 'error' : 'ok'} role="status">{message.text}</p>}
          {saved && <p className="ok" role="status">Bill {saved.bill_no} saved. <Link to={`/bills/${saved.id}`}>Open bill</Link></p>}
          {camera && <CameraScanner onCode={addByCode} status={message.text} onClose={() => setCamera(false)} />}
          {stock.error && <p className="error">{stock.error}</p>}
          {stock.data && !products.length && <p className="muted">No matching items in stock.</p>}
          <div className="tiles">
            {products.map((p) => {
              const count = Number(cart[p.key]) || 0;
              const limit = most(p);
              return (
                <button type="button" key={p.key} className="tile" disabled={count >= limit} aria-label={`Add ${p.name} ${p.size}`} onClick={() => add(p)}>
                  <span className="pic">{p.combo_id ? <Layers size={52} strokeWidth={1.4} aria-hidden="true" /> : <ProductImage product={p} size={52} />}</span>
                  <b>{p.name}</b>
                  {p.combo_id && <small className="inside" title={p.inside}>{p.inside}</small>}
                  <small>{p.size ? `${brand.size} ${p.size} · ` : ''}{limit} left</small>
                  <span className="price">{rupees(p.price)}<i><Plus size={16} strokeWidth={3} /></i></span>
                  {count > 0 && <em>{count}</em>}
                </button>
              );
            })}
          </div>
        </div>

        <form className="pos-order" id="order" ref={form} onSubmit={save}>
          <header>
            <ShoppingCart size={21} className="accent" /><h2>Order Details</h2>
            <button type="button" className="clear" disabled={!lines.length} onClick={clear}>Clear all</button>
          </header>
          <div className="block"><small>ORDER ID</small><b>Given when the bill is saved</b></div>
          <details className="block" open={Boolean(info.supply_state) || undefined}>
            <summary><small>CUSTOMER PROFILE</small><b>{info.customer_name || 'Walk-in Customer'}</b></summary>
            <label>Customer name<input value={info.customer_name} required={Boolean(info.supply_state)} onChange={set('customer_name')} /></label>
            <label>Customer phone<input inputMode="tel" value={info.customer_phone} onChange={set('customer_phone')} /></label>
            <label>Goods delivered to
              <select value={info.supply_state} onChange={set('supply_state')}>
                <option value="">Handed over in the shop (CGST + SGST)</option>
                {(states.data || []).map((s) => <option key={s.code} value={s.code}>Delivery to {s.name}</option>)}
              </select>
            </label>
            {info.supply_state && (
              <>
                <label>Delivery address<input required maxLength={200} value={info.delivery_address} onChange={set('delivery_address')} /></label>
                <p className="muted small">A delivery outside the shop’s state is billed with IGST.</p>
              </>
            )}
          </details>

          <div className="items-head"><b>ORDER DETAILS</b><span className="pill green">Items: {pieces}</span></div>
          <div className="items">
            {!lines.length && <p className="muted">Tap a product or scan a barcode to add it.</p>}
            {lines.map((p) => {
              const qty = cart[p.key];
              const limit = most(p);
              return (
                <div className="item" key={p.key}>
                  <span className="thumb">{p.combo_id ? <Layers size={22} aria-hidden="true" /> : <ProductImage product={p} size={22} />}</span>
                  <span className="name"><b>{p.name}</b><small>{p.inside ? `${p.inside} · ` : p.size ? `${brand.size} ${p.size} · ` : ''}{rupees(p.price)}</small></span>
                  <span className="stepper">
                    <button type="button" aria-label={`One less ${p.name}`} disabled={qty <= 1} onClick={() => setQty(p.key, Number(qty) - 1)}><Minus size={14} /></button>
                    <input id={`qty-${p.key}`} type="number" min="1" max={limit} required value={qty} aria-label={`Quantity of ${p.name} ${p.size}`}
                      onChange={(e) => setQty(p.key, e.target.value === '' ? '' : Number(e.target.value))} />
                    <button type="button" aria-label={`One more ${p.name}`} disabled={qty >= limit} onClick={() => setQty(p.key, (Number(qty) || 0) + 1)}><Plus size={14} /></button>
                  </span>
                  <b className="cost">{rupees(p.price * (Number(qty) || 0))}</b>
                  <button type="button" className="bin" aria-label={`Remove ${p.name} ${p.size}`} onClick={() => remove(p.key)}><Trash2 size={16} /></button>
                </div>
              );
            })}
          </div>

          <div className="sum"><span>CART TOTAL</span><b>{rupees(sums.gross / 100)}</b></div>
          <div className="sum">
            <label htmlFor="discount">DISCOUNT %</label>
            <input id="discount" ref={discountBox} type="number" min="0" max="90" step="0.01" placeholder="0" value={info.discount_percent} onChange={set('discount_percent')} />
            <b>− {rupees(sums.discount / 100)}</b>
          </div>
          <div className="sum"><span>GST (included in price)</span><b>{rupees(sums.tax / 100)}</b></div>
          <div className="payable"><span>TOTAL PAYABLE</span><b>{rupees(sums.total / 100)}</b></div>

          <small className="label">SELECT PAYMENT METHOD</small>
          <div className="payments" role="group" aria-label="Payment method">
            {PAYMENTS.map(([mode, Icon]) => (
              <button type="button" key={mode} aria-pressed={info.payment_mode === mode} className={info.payment_mode === mode ? 'on' : ''}
                onClick={() => setInfo({ ...info, payment_mode: mode })}><Icon size={17} /> {mode}</button>
            ))}
          </div>
          <button className="save" disabled={busy || !lines.length}><Save size={18} /> SAVE BILL <kbd>Ctrl + S</kbd></button>
        </form>
      </div>

      <div className="pos-foot">
        <div className="shortcuts">
          <h3>Keyboard Shortcuts Helper</h3>
          {SHORTCUTS.map(([label, key]) => <span key={key}>{label}<kbd>{key}</kbd></span>)}
        </div>
        <div className="quick">
          <Link to="/bills"><i className="chip blue"><ReceiptText size={20} /></i>Past bills</Link>
          <Link to="/bills"><i className="chip orange"><RotateCcw size={20} /></i>Returns</Link>
        </div>
      </div>

      {lines.length > 0 && (
        <button type="button" className="pos-jump" onClick={() => document.getElementById('order').scrollIntoView({ behavior: 'smooth' })}>
          <span>{pieces} item{pieces === 1 ? '' : 's'} · {rupees(sums.total / 100)}</span><span>View bill</span>
        </button>
      )}
    </>
  );
}
