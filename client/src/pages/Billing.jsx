import { useState } from 'react';
import { Camera, ScanLine } from 'lucide-react';
import { CameraScanner } from '../barcode';
import { useNavigate } from 'react-router-dom';
import { api, qs } from '../api';
import { PageHead, ShopPicker, rupees, useAction, useData, useShop } from '../ui';

export default function Billing() {
  const [shop, setShop] = useShop();
  return (
    <>
      <PageHead title="New bill" />
      <div className="bar"><ShopPicker value={shop} onChange={setShop} /></div>
      {shop ? <Cart key={shop} shop={shop} /> : <p className="muted">Select a shop to start billing.</p>}
    </>
  );
}

function Cart({ shop }) {
  const stock = useData(`/stock${qs({ location: 'shop', shop_id: shop })}`);
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState({});
  const [info, setInfo] = useState({ customer_name: '', customer_phone: '', payment_mode: 'Cash', discount_percent: '', supply_state: '', delivery_address: '' });
  const states = useData('/states');
  const [scan, setScan] = useState('');
  const [scanned, setScanned] = useState({ text: '', bad: false });
  const [camera, setCamera] = useState(false);
  const [run, busy] = useAction();
  const navigate = useNavigate();

  const products = (stock.data || []).filter((p) => p.qty > 0 && `${p.name} ${p.size} ${p.category}`.toLowerCase().includes(search.toLowerCase()));
  const lines = (stock.data || []).filter((p) => cart[p.product_id] !== undefined);
  const gross = lines.reduce((t, p) => t + p.price * (Number(cart[p.product_id]) || 0), 0);
  const discount = (gross * (Number(info.discount_percent) || 0)) / 100;
  const set = (k) => (e) => setInfo({ ...info, [k]: e.target.value });
  const remove = (id) => setCart(({ [id]: _gone, ...rest }) => rest);

  const addByCode = (raw) => {
    const code = raw.trim();
    if (!code || !stock.data) return;
    const p = stock.data.find((x) => x.barcode === code);
    if (!p) return setScanned({ text: `No product has barcode ${code}`, bad: true });
    const name = `${p.name} ${p.size}`;
    setCart((current) => {
      const have = Number(current[p.product_id]) || 0;
      if (have >= p.qty) {
        setScanned({ text: p.qty ? `All ${p.qty} of ${name} are already on the bill` : `${name} is out of stock in the shop`, bad: true });
        return current;
      }
      setScanned({ text: `Added ${name} (${have + 1})`, bad: false });
      return { ...current, [p.product_id]: have + 1 };
    });
  };

  const generate = (e) => {
    e.preventDefault();
    run(async () => {
      const { id } = await api.post('/bills', { ...info, shop_id: shop, items: lines.map((p) => ({ product_id: p.product_id, qty: cart[p.product_id] })) });
      navigate(`/bills/${id}`);
    }, 'Bill saved').then((ok) => !ok && stock.reload());
  };

  return (
    <div className="split">
      <section>
        <form className="scan" onSubmit={(e) => { e.preventDefault(); addByCode(scan); setScan(''); }}>
          <ScanLine size={22} className="accent" />
          <input autoFocus value={scan} onChange={(e) => setScan(e.target.value)} aria-label="Scan barcode" placeholder="Scan barcode, or type it and press Enter" />
          <button type="button" className="ghost" onClick={() => setCamera(true)}><Camera size={18} /> Camera</button>
        </form>
        {scanned.text && <p className={scanned.bad ? 'error' : 'ok'} role="status">{scanned.text}</p>}
        {camera && <CameraScanner onCode={addByCode} status={scanned.text} onClose={() => setCamera(false)} />}
        <input placeholder="Search item, size or category" value={search} onChange={(e) => setSearch(e.target.value)} />
        {stock.error && <p className="error">{stock.error}</p>}
        {stock.data && !products.length && <p className="muted">No matching items in stock.</p>}
        <ul className="picker">
          {products.map((p) => (
            <li key={p.product_id}>
              <span><b>{p.name} {p.size}</b><small>{p.category} · {p.qty} in shop</small></span>
              <span>{rupees(p.price)}</span>
              <button type="button" disabled={(cart[p.product_id] || 0) >= p.qty}
                onClick={() => setCart({ ...cart, [p.product_id]: (Number(cart[p.product_id]) || 0) + 1 })}>Add</button>
            </li>
          ))}
        </ul>
      </section>
      <form className="form panel" onSubmit={generate}>
        <h2>Bill</h2>
        {!lines.length && <p className="muted">No items added.</p>}
        {lines.map((p) => (
          <div className="line" key={p.product_id}>
            <span>{p.name} {p.size}</span>
            <input type="number" min="1" max={p.qty} required aria-label={`Quantity of ${p.name} ${p.size}`} value={cart[p.product_id]}
              onChange={(e) => setCart({ ...cart, [p.product_id]: e.target.value })} />
            <span>{rupees(p.price * cart[p.product_id])}</span>
            <button type="button" className="ghost" onClick={() => remove(p.product_id)}>Remove</button>
          </div>
        ))}
        <label>Customer name<input value={info.customer_name} required={Boolean(info.supply_state)} onChange={set('customer_name')} /></label>
        <label>Customer phone<input value={info.customer_phone} onChange={set('customer_phone')} /></label>
        <label>Discount %<input type="number" min="0" max="90" step="0.01" value={info.discount_percent} onChange={set('discount_percent')} /></label>
        <label>Payment<select value={info.payment_mode} onChange={set('payment_mode')}><option>Cash</option><option>UPI</option><option>Card</option></select></label>
        <label>Goods delivered to
          <select value={info.supply_state} onChange={set('supply_state')}>
            <option value="">Handed over in the shop (CGST + SGST)</option>
            {(states.data || []).map((s) => <option key={s.code} value={s.code}>Delivery to {s.name}</option>)}
          </select>
        </label>
        {info.supply_state && (
          <>
            <label>Delivery address<input required maxLength={200} value={info.delivery_address} onChange={set('delivery_address')} /></label>
            <p className="muted small">A delivery outside the shop’s state is billed with IGST. A customer buying in the shop pays CGST + SGST, wherever they live.</p>
          </>
        )}
        {discount > 0 && <div className="total small"><span>Discount</span><span>− {rupees(discount)}</span></div>}
        <div className="total"><span>Total (GST included)</span><span>{rupees(gross - discount)}</span></div>
        <button disabled={busy || !lines.length}>Generate bill</button>
      </form>
    </div>
  );
}
