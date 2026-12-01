import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Banknote, CreditCard, LayoutGrid, Maximize, Minus, Plus, Printer, QrCode, ReceiptText, RotateCcw, ScanLine, Search, ShoppingCart, Trash2, Wallet } from 'lucide-react';
import { api, qs } from '../api';
import { CameraScanner } from '../barcode';
import { CashDialog } from '../cash';
import { ProductImage, categoryIcon } from '../product';
import { ShopPicker, rupees, useAction, useData, useShop } from '../ui';
import './pos.css';

const PAYMENTS = [['Cash', Banknote, 'F8'], ['Card', CreditCard, 'F9'], ['UPI', QrCode, 'F10']];
const SHORTCUTS = [['Search item', 'F1'], ['Quantity', 'F2'], ['Discount', 'F3'], ['Remove last item', 'F4'], ['Cash', 'F8'], ['Card', 'F9'],
  ['UPI', 'F10'], ['Clear bill', 'Esc'], ['Save & print', 'Ctrl + P']];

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
function amounts(price, qty, percent) {
  const gross = Math.round(price * 100) * qty;
  const discount = Math.round((gross * percent) / 100);
  const total = gross - discount;
  const rate = total / qty / 1.05 <= 250000 ? 5 : 18;
  const half = Math.round((total - (total * 100) / (100 + rate)) / 2);
  return { gross, discount, total, tax: half * 2 };
}

function Terminal({ shop }) {
  const stock = useData(`/stock${qs({ location: 'shop', shop_id: shop })}`);
  const states = useData('/states');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [cart, setCart] = useState({}); // product_id -> quantity
  const [order, setOrder] = useState([]); // product ids, in the order added
  const [info, setInfo] = useState({ customer_name: '', customer_phone: '', payment_mode: 'Cash', discount_percent: '', supply_state: '', delivery_address: '' });
  const [message, setMessage] = useState({ text: '', bad: false });
  const [camera, setCamera] = useState(false);
  const [run, busy] = useAction();
  const navigate = useNavigate();
  const form = useRef(null);
  const searchBox = useRef(null);
  const discountBox = useRef(null);

  const all = stock.data || [];
  const inStock = all.filter((p) => p.qty > 0);
  const categories = [...new Set(inStock.map((p) => p.category))];
  const term = search.trim().toLowerCase();
  const matching = (list) => list.filter((p) => `${p.name} ${p.size} ${p.category} ${p.barcode}`.toLowerCase().includes(term));
  const products = matching(inStock).filter((p) => !category || p.category === category);
  const lines = order.map((id) => all.find((p) => p.product_id === id)).filter((p) => p && cart[p.product_id] !== undefined);
  const percent = Math.min(90, Math.max(0, Number(info.discount_percent) || 0));
  const sums = lines.reduce((t, p) => {
    const qty = Number(cart[p.product_id]) || 0;
    if (!qty) return t;
    const a = amounts(p.price, qty, percent);
    return { gross: t.gross + a.gross, discount: t.discount + a.discount, total: t.total + a.total, tax: t.tax + a.tax };
  }, { gross: 0, discount: 0, total: 0, tax: 0 });
  const pieces = lines.reduce((t, p) => t + (Number(cart[p.product_id]) || 0), 0);

  const set = (k) => (e) => setInfo((i) => ({ ...i, [k]: e.target.value }));
  const setQty = (id, qty) => setCart((c) => ({ ...c, [id]: qty }));
  const remove = (id) => { setCart(({ [id]: _gone, ...rest }) => rest); setOrder((o) => o.filter((x) => x !== id)); };
  const clear = () => { setCart({}); setOrder([]); setMessage({ text: '', bad: false }); };

  const add = (p) => {
    const name = `${p.name} ${p.size}`.trim();
    setOrder((o) => (o.includes(p.product_id) ? o : [...o, p.product_id]));
    setCart((current) => {
      const have = Number(current[p.product_id]) || 0;
      if (have >= p.qty) {
        setMessage({ text: p.qty ? `All ${p.qty} of ${name} are already on the bill` : `${name} is out of stock in the shop`, bad: true });
        return current;
      }
      setMessage({ text: `Added ${name} (${have + 1})`, bad: false });
      return { ...current, [p.product_id]: have + 1 };
    });
  };
  const addByCode = (raw) => {
    const code = raw.trim();
    if (!code || !stock.data) return;
    const p = all.find((x) => x.barcode === code);
    if (!p) return setMessage({ text: `No product has barcode ${code}`, bad: true });
    if (!p.qty) return setMessage({ text: `${p.name} ${p.size} is out of stock in the shop`, bad: true });
    add(p);
  };
  // Enter: an exact barcode (also what a scanner gun sends), else the only product that matches.
  const submitSearch = (e) => {
    e.preventDefault();
    if (!term || !stock.data) return;
    const byCode = all.find((x) => x.barcode === search.trim());
    const found = matching(inStock);
    if (byCode) addByCode(search);
    else if (found.length === 1) add(found[0]);
    else return setMessage({ text: found.length ? 'More than one item matches. Tap the one you want.' : `Nothing in stock matches “${search.trim()}”`, bad: true });
    setSearch('');
  };

  const save = (e) => {
    e.preventDefault();
    if (!lines.length || busy) return;
    run(async () => {
      const { id } = await api.post('/bills', { ...info, shop_id: shop, items: lines.map((p) => ({ product_id: p.product_id, qty: cart[p.product_id] })) });
      navigate(`/bills/${id}?print=1`);
    }, 'Bill saved').then((ok) => !ok && stock.reload());
  };

  const keys = useRef(null);
  keys.current = (e) => {
    if (document.querySelector('.overlay')) return;
    const mode = PAYMENTS.find(([, , key]) => key === e.key);
    const last = lines.at(-1);
    let used = true;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') form.current.requestSubmit();
    else if (e.key === 'F1') searchBox.current.focus();
    else if (e.key === 'F2' && last) document.getElementById(`qty-${last.product_id}`).select();
    else if (e.key === 'F3') discountBox.current.focus();
    else if (e.key === 'F4' && last) remove(last.product_id);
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
            const Icon = c ? categoryIcon(c) : LayoutGrid;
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
          {camera && <CameraScanner onCode={addByCode} status={message.text} onClose={() => setCamera(false)} />}
          {stock.error && <p className="error">{stock.error}</p>}
          {stock.data && !products.length && <p className="muted">No matching items in stock.</p>}
          <div className="tiles">
            {products.map((p) => (
              <button type="button" key={p.product_id} className="tile" disabled={(cart[p.product_id] || 0) >= p.qty}
                aria-label={`Add ${p.name} ${p.size}`} onClick={() => add(p)}>
                <span className="pic"><ProductImage product={p} size={52} /></span>
                <b>{p.name}</b>
                <small>{p.size ? `Size ${p.size} · ` : ''}{p.qty} left</small>
                <span className="price">{rupees(p.price)}<i><Plus size={16} strokeWidth={3} /></i></span>
                {cart[p.product_id] > 0 && <em>{cart[p.product_id]}</em>}
              </button>
            ))}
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
              const qty = cart[p.product_id];
              return (
                <div className="item" key={p.product_id}>
                  <span className="thumb"><ProductImage product={p} size={22} /></span>
                  <span className="name"><b>{p.name}</b><small>{p.size ? `Size ${p.size} · ` : ''}{rupees(p.price)}</small></span>
                  <span className="stepper">
                    <button type="button" aria-label={`One less ${p.name}`} disabled={qty <= 1} onClick={() => setQty(p.product_id, Number(qty) - 1)}><Minus size={14} /></button>
                    <input id={`qty-${p.product_id}`} type="number" min="1" max={p.qty} required value={qty} aria-label={`Quantity of ${p.name} ${p.size}`}
                      onChange={(e) => setQty(p.product_id, e.target.value === '' ? '' : Number(e.target.value))} />
                    <button type="button" aria-label={`One more ${p.name}`} disabled={qty >= p.qty} onClick={() => setQty(p.product_id, (Number(qty) || 0) + 1)}><Plus size={14} /></button>
                  </span>
                  <b className="cost">{rupees(p.price * (Number(qty) || 0))}</b>
                  <button type="button" className="bin" aria-label={`Remove ${p.name} ${p.size}`} onClick={() => remove(p.product_id)}><Trash2 size={16} /></button>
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
          <button className="save" disabled={busy || !lines.length}><Printer size={18} /> SAVE &amp; PRINT BILL <kbd>Ctrl + P</kbd></button>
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
