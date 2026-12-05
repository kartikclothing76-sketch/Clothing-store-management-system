import { Fragment, createContext, useCallback, useContext, useEffect, useState, useLayoutEffect, useRef } from 'react';
import { NavLink } from 'react-router-dom';
import { Banknote, BarChart3, Boxes, ClipboardList, FilePlus2, Headset, Package, ReceiptText, ScrollText, Settings, Store, UserCog, Users, Wallet } from 'lucide-react';
import rail from './assets/rail.jpg';
import { useBrand } from './brand';
import { api, cache } from './api';

export const App = createContext(null);
export const useApp = () => useContext(App);

export const rupees = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const dateTime = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
export const isBoss = (u) => u.role === 'admin' || u.role === 'owner';
export const ROLE_NAMES = { admin: 'Admin', owner: 'Owner', shopkeeper: 'Shop keeper', shop_storage: 'Shop storage manager', main_storage: 'Main storage manager' };

/** Load data from the API; pass null to skip. A page seen before shows at once while fresh data loads. */
export function useData(url) {
  const [state, setState] = useState({ url: null, data: null, error: '' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    if (!url) return undefined;
    api.get(url).then(
      (data) => { cache.set(url, data); if (live) setState({ url, data, error: '' }); },
      (e) => live && setState({ url, data: null, error: e.message }));
    return () => { live = false; };
  }, [url, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const fresh = state.url === url;
  return { data: fresh ? state.data : (url && cache.get(url)) || null, error: fresh ? state.error : '', reload };
}

const IDLE = 5 * 60 * 1000;
/**
 * Refresh every minute, only while someone is using the app. A screen left open must not keep the free database
 * awake all day and night. Coming back refreshes at once.
 */
export function usePoll(refresh) {
  useEffect(() => {
    let used = Date.now();
    const back = () => {
      if (document.visibilityState !== 'visible') return;
      const away = Date.now() - used > IDLE;
      used = Date.now();
      if (away) refresh();
    };
    const events = ['pointerdown', 'pointermove', 'keydown', 'scroll', 'visibilitychange'];
    events.forEach((e) => window.addEventListener(e, back, true));
    const timer = setInterval(() => { if (document.visibilityState === 'visible' && Date.now() - used <= IDLE) refresh(); }, 60000);
    return () => { clearInterval(timer); events.forEach((e) => window.removeEventListener(e, back, true)); };
  }, [refresh]);
}

/** Run an action and show its result or error. */
export function useAction() {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const run = async (fn, done) => {
    setBusy(true);
    try { await fn(); if (done) toast(done); return true; }
    catch (e) { toast([e.message, ...(e.details || []).slice(0, 10)].join('\n'), true); return false; }
    finally { setBusy(false); }
  };
  return [run, busy];
}

/** Shop selector for admin/owner/main storage; shop users are fixed to their own shop. */
export function ShopPicker({ value, onChange, all }) {
  const { user, shops } = useApp();
  if (user.shop_id) return <span className="tag">{user.shop_name}</span>;
  return (
    <label>Shop
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{all ? 'All shops' : 'Select shop…'}</option>
        {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </label>
  );
}
export function useShop() {
  const { user, shops } = useApp();
  const [shop, setShop] = useState('');
  const value = user.shop_id ? String(user.shop_id) : shop;
  return [value, setShop, shops];
}

/** Never scroll sideways: a table that would not fit is shown as one card per row, labelled by its headings. */
export function Fit({ children, className = '' }) {
  const box = useRef(null);
  const check = useCallback(() => {
    const el = box.current;
    const table = el?.querySelector('table');
    if (!table) return;
    el.classList.remove('stack', 'tight');
    const heads = [...(table.tHead?.rows[0]?.cells || [])].map((th) => th.textContent);
    for (const row of table.tBodies[0]?.rows || []) [...row.cells].forEach((cell, i) => { cell.dataset.label = heads[i] || ''; });
    const over = () => table.scrollWidth > el.clientWidth + 1;
    const narrow = el.clientWidth < heads.length * 70; // columns this thin cannot be read
    if (!narrow && (over() || el.clientWidth < heads.length * 100)) el.classList.add('tight');
    if (narrow || over()) { el.classList.remove('tight'); el.classList.add('stack'); }
  }, []);
  useLayoutEffect(check);
  useEffect(() => {
    let width = box.current.clientWidth;
    const watch = new ResizeObserver(() => {
      if (box.current && box.current.clientWidth !== width) { width = box.current.clientWidth; check(); }
    });
    watch.observe(box.current);
    document.fonts?.ready.then(check);
    return () => watch.disconnect();
  }, [check]);
  return <div ref={box} className={`fit ${className}`}>{children}</div>;
}

export function Table({ columns, rows, empty = 'Nothing to show yet.', error }) {
  if (error) return <p className="error">{error} <button type="button" className="ghost" onClick={() => window.location.reload()}>Try again</button></p>;
  if (!rows) return <p className="muted">Loading…</p>;
  if (!rows.length) return <p className="muted">{empty}</p>;
  return (
    <Fit>
      <table>
        <thead><tr>{columns.map(([h], i) => <th key={i}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => <tr key={r.id ?? r.product_id ?? r.employee_id ?? i}>{columns.map(([, f], j) => <td key={j}>{typeof f === 'function' ? f(r) : r[f]}</td>)}</tr>)}
        </tbody>
      </table>
    </Fit>
  );
}

export function Modal({ title, onClose, children }) {
  return (
    <div className="overlay">
      <div className="modal" role="dialog" aria-label={title}>
        <header><h2>{title}</h2><button type="button" className="ghost" onClick={onClose}>Close</button></header>
        {children}
      </div>
    </div>
  );
}

// inputMode "none" keeps the phone's own keyboard closed; the number pad on screen is used instead.
export const PIN_FIELD = { pin: true, type: 'password', inputMode: 'none', pattern: '[0-9]{6}', maxLength: 6, required: true, autoComplete: 'off', title: '6 digits' };
const digits = (text) => text.replace(/\D/g, '').slice(0, 6);

function NumPad({ value, onChange }) {
  const key = (label, next, name) => (
    // Keeping focus where it is stops the page jumping between taps.
    <button type="button" key={label} aria-label={name} onMouseDown={(e) => e.preventDefault()} onClick={() => onChange(next)}>{label}</button>
  );
  const digit = (d) => key(d, digits(value + d));
  return (
    <div className="numpad" role="group" aria-label="Number pad">
      {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(digit)}
      {key('Clear', '', 'Clear')}
      {digit('0')}
      {key('⌫', value.slice(0, -1), 'Delete last digit')}
    </div>
  );
}

/** fields: [{name, label, type, options:[[value,label]], required, ...inputProps}] */
export function Form({ fields, initial = {}, submit = 'Save', onSubmit }) {
  const [values, setValues] = useState(() => Object.fromEntries(fields.map((f) => [f.name, initial[f.name] ?? f.default ?? ''])));
  const [run, busy] = useAction();
  const set = (name) => (e) => setValues((v) => ({ ...v, [name]: e.target.value }));
  // One number pad at a time, under the PIN box being filled.
  const pins = fields.filter((f) => f.pin).map((f) => f.name);
  const [active, setActive] = useState(pins[0]);
  const setPin = (name, value) => {
    setValues((v) => ({ ...v, [name]: value }));
    const next = pins[pins.indexOf(name) + 1];
    if (value.length === 6 && next && !values[next]) setActive(next);
  };
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => onSubmit(values)); }}>
      {fields.filter((f) => !f.show || f.show(values)).map(({ name, label, options, show, default: _d, pin, ...props }) => (
        <Fragment key={name}>
          <label>{label}
            {options
              ? <select value={values[name]} onChange={set(name)} {...props}><option value="">Select…</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              : <input value={values[name]} onChange={pin ? (e) => setPin(name, digits(e.target.value)) : set(name)} onFocus={pin ? () => setActive(name) : undefined} {...props} />}
          </label>
          {pin && active === name && <NumPad value={values[name]} onChange={(value) => setPin(name, value)} />}
        </Fragment>
      ))}
      <button disabled={busy}>{submit}</button>
    </form>
  );
}

export function Logo() {
  const brand = useBrand();
  return (
    <div className="logo">
      <img src={brand.logo} alt="" width="64" height="64" />
      <strong>{brand.name}</strong>
      <small>Manage • Track • Grow</small>
    </div>
  );
}

const HEADS = {
  'Cash counter': [Banknote, 'Cash in the drawer, day by day.'],
  'New bill': [FilePlus2, 'Pick items, apply a discount and generate a GST bill.'],
  'Bills & invoices': [ReceiptText, 'Find, reprint or save any saved bill.'],
  'Sales reports': [BarChart3, 'Daily, weekly, monthly and yearly sales.'],
  Stock: [Boxes, 'Track and move stock between storage and shop.'],
  'Stock requests': [ClipboardList, 'Requests from the shop floor to shop storage.'],
  'Categories & products': [Package, 'What you sell, and at what price.'],
  'Employees & leave': [Users, 'Your team, their details and leave.'],
  'Salary & monthly reports': [Wallet, 'Monthly salary, deductions and reports.'],
  Shops: [Store, 'Add, edit or remove shops.'],
  Users: [UserCog, 'Logins and roles.'],
  'System logs': [ScrollText, 'Who did what, and when. Visible to admins only.'],
  Settings: [Settings, 'Your account and password.'],
  'Help & Support': [Headset, 'How to do everyday tasks.'],
};

export function PageHead({ title }) {
  const [Icon, sub] = HEADS[title];
  return (
    <div className="pagehead no-print-image">
      <span className="chip orange"><Icon size={24} /></span>
      <div><h1>{title}</h1><p>{sub}</p></div>
      <img src={rail} alt="" className="no-print deco" />
    </div>
  );
}

/** Tabs joining Users, Shops and Logs. */
export function AdminTabs() {
  const { user } = useApp();
  return (
    <div className="tabs no-print">
      <NavLink to="/users">Users</NavLink>
      <NavLink to="/shops">Shops</NavLink>
      {user.role === 'admin' && <NavLink to="/logs">System logs</NavLink>}
    </div>
  );
}

/** Confirm a permanent delete. */
export function DangerModal({ title, children, action, onConfirm, onClose }) {
  const [run, busy] = useAction();
  return (
    <Modal title={title} onClose={onClose}>
      {children}
      <button type="button" className="delete" disabled={busy} onClick={() => run(onConfirm)}>{action}</button>
    </Modal>
  );
}
