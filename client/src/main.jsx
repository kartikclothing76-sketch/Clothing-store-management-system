import { StrictMode, Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Banknote, BarChart3, Boxes, ClipboardList, FilePlus2, Home, Package, ReceiptText, UserCog, Users as UsersIcon, Wallet } from 'lucide-react';
import '@fontsource-variable/urbanist';
import '@fontsource/caveat/600.css';
import { api, session } from './api';
import { App, Form, Logo, PIN_FIELD, useData } from './ui';
import Layout from './Layout';
import { Locked, PaymentReminder, reminderDue, useSessionWatch } from './access';
import { registerApp } from './install';
import rail from './assets/rail.jpg';
import { useBrand } from './brand';
import Dashboard from './pages/Dashboard';
import { useAutoDownload } from './download';
import './style.css';

/** Loads every screen's code ahead of time; a failure is fine, the screen asks again when opened. */
const preload = () => [
  () => import('./pages/Billing'),
  () => import('./pages/Bill'),
  () => import('./pages/Reports'),
  () => import('./pages/Stock'),
  () => import('./pages/Requests'),
  () => import('./pages/Catalog'),
  () => import('./pages/Employees'),
  () => import('./pages/Salary'),
  () => import('./pages/Bills'),
  () => import('./pages/Cash'),
  () => import('./pages/CreditNote'),
  () => import('./pages/Admin'),
  () => import('./pages/Account'),
].forEach((load) => load().catch(() => {}));

const Billing = lazy(() => import('./pages/Billing'));
const Bill = lazy(() => import('./pages/Bill'));
const Reports = lazy(() => import('./pages/Reports'));
const Stock = lazy(() => import('./pages/Stock'));
const Requests = lazy(() => import('./pages/Requests'));
const Catalog = lazy(() => import('./pages/Catalog'));
const Employees = lazy(() => import('./pages/Employees'));
const Salary = lazy(() => import('./pages/Salary'));
const Cash = lazy(() => import('./pages/Cash'));
const Bills = lazy(() => import('./pages/Bills'));
const CreditNote = lazy(() => import('./pages/CreditNote'));
const Shops = lazy(() => import('./pages/Admin').then((m) => ({ default: m.Shops })));
const Users = lazy(() => import('./pages/Admin').then((m) => ({ default: m.Users })));
const Logs = lazy(() => import('./pages/Admin').then((m) => ({ default: m.Logs })));
const Help = lazy(() => import('./pages/Account').then((m) => ({ default: m.Help })));
const SettingsPage = lazy(() => import('./pages/Account').then((m) => ({ default: m.SettingsPage })));

// Admin and owner see every page except where noted. The server enforces the same rules.
const PAGES = [
  { path: '/', label: 'Dashboard', icon: Home, el: <Dashboard />, roles: ['shopkeeper', 'shop_storage', 'main_storage'] },
  { path: '/billing', label: 'New bill', icon: FilePlus2, el: <Billing />, roles: ['shopkeeper'] },
  { path: '/cash', label: 'Cash counter', icon: Banknote, el: <Cash />, roles: ['shopkeeper'] },
  { path: '/bills', label: 'Bill / Invoice', icon: ReceiptText, el: <Bills />, roles: ['shopkeeper'] },
  { path: '/reports', label: 'Sales reports', icon: BarChart3, el: <Reports />, roles: ['shopkeeper'] },
  { path: '/stock', label: 'Stock management', icon: Boxes, el: <Stock />, roles: ['shopkeeper', 'shop_storage', 'main_storage'] },
  { path: '/requests', label: 'Stock requests', icon: ClipboardList, el: <Requests />, roles: ['shopkeeper', 'shop_storage'] },
  { path: '/catalog', label: 'Categories & products', icon: Package, el: <Catalog />, roles: ['shopkeeper', 'main_storage'] },
  { path: '/employees', label: 'Employees & leave', icon: UsersIcon, el: <Employees />, roles: ['shopkeeper'] },
  { path: '/salary', label: 'Salary', icon: Wallet, el: <Salary />, roles: ['shopkeeper'] },
  { path: '/users', label: 'Users & shops', adminLabel: 'Users, shops & logs', icon: UserCog, el: <Users />, roles: [], also: ['/shops', '/logs'] },
  { path: '/shops', label: 'Shops', el: <Shops />, roles: [], hidden: true },
  { path: '/logs', label: 'System logs', el: <Logs />, roles: [], adminOnly: true, hidden: true },
];
// With one shop, a storage manager also does the main storage work.
const canOpen = (page, { role, storekeeper }) => (page.adminOnly ? role === 'admin'
  : role === 'admin' || role === 'owner' || page.roles.includes(role) || Boolean(storekeeper && page.roles.includes('main_storage')));

function Login({ onLogin }) {
  const brand = useBrand();
  const [error, setError] = useState('');
  const [mode, setMode] = useState('password');
  const [name, setName] = useState('');
  return (
    <div className="login">
      <div className="art">
        <img src={rail} alt="" className="deco" />
        <p>{brand.slogan[0]}<br />{brand.slogan[1]}</p>
      </div>
      <div className="box">
        <Logo />
        <h1>Welcome back</h1>
        <p className="muted">Sign in to manage your {brand.store}.</p>
        <div className="tabs" role="group" aria-label="Sign in with">
          {[['password', 'Password'], ['pin', 'PIN']].map(([key, label]) => (
            <button type="button" key={key} aria-pressed={mode === key} className={mode === key ? 'on' : ''}
              onClick={() => { setMode(key); setError(''); }}>{label}</button>
          ))}
        </div>
        <Form key={mode} submit="Sign in" initial={{ username: name }}
          fields={[{ name: 'username', label: 'Username', required: true, autoComplete: 'username', onInput: (e) => setName(e.target.value) },
            mode === 'pin' ? { ...PIN_FIELD, name: 'pin', label: '6-digit PIN' }
              : { name: 'password', label: 'Password', type: 'password', required: true, autoComplete: 'current-password' }]}
          onSubmit={async (v) => {
            setError('');
            try { const r = await api.post('/auth/login', v); session.token = r.token; onLogin(r.user); }
            catch (e) { setError(e.message); }
          }} />
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}

/** Needs the app context, so it sits inside the provider. */
function AutoDownload() { useAutoDownload(); return null; }

function Shell({ user, toast }) {
  const shops = useData('/shops');
  // Fetch the other screens' code in the background, so changing screens does not wait for it.
  useEffect(() => { const t = setTimeout(preload, 1500); return () => clearTimeout(t); }, []);
  const pages = PAGES.filter((p) => canOpen(p, user))
    .map((p) => (user.role === 'admin' && p.adminLabel ? { ...p, label: p.adminLabel } : p));
  return (
    <App.Provider value={{ user, toast, shops: shops.data || [], reloadShops: shops.reload }}>
      <AutoDownload />
      <Layout user={user} pages={pages}>
        <Suspense fallback={<p className="muted">Loading…</p>}>
        <Routes>
          {pages.map((p) => <Route key={p.path} path={p.path} element={p.el} />)}
          {canOpen(PAGES[1], user) && <Route path="/bills/:id" element={<Bill />} />}
          {canOpen(PAGES[1], user) && <Route path="/returns/:id" element={<CreditNote />} />}
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/help" element={<Help />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
      </Layout>
    </App.Provider>
  );
}

function Root() {
  const [user, setUser] = useState(undefined);
  const [message, setMessage] = useState(null);
  const [reminder, setReminder] = useState(false);
  useSessionWatch(user);
  const toast = useCallback((text, bad) => setMessage({ text, bad, id: Date.now() }), []);
  useEffect(() => {
    if (!session.token) return setUser(null);
    api.get('/auth/me').then(setUser, () => setUser(null));
  }, []);
  useEffect(() => {
    if (!message) return undefined;
    const t = setTimeout(() => setMessage(null), message.bad ? 9000 : 3500);
    return () => clearTimeout(t);
  }, [message]);
  if (sessionStorage.getItem('locked')) return <Locked />;
  if (user === undefined) return null;
  if (user && reminder) return <PaymentReminder user={user} onContinue={() => setReminder(false)} />;
  const signedIn = (u) => { setReminder(reminderDue(u)); setUser(u); };
  return (
    <BrowserRouter>
      {user ? <Shell user={user} toast={toast} /> : <App.Provider value={{ toast }}><Login onLogin={signedIn} /></App.Provider>}
      {message && <div className={`toast ${message.bad ? 'bad' : ''}`} role="status" onClick={() => setMessage(null)}>{message.text}</div>}
    </BrowserRouter>
  );
}

registerApp();
// After a new version is published, an open app may ask for files that are gone: reload to get the new ones.
window.addEventListener('vite:preloadError', (e) => {
  if (Date.now() - Number(sessionStorage.getItem('reloaded') || 0) < 30000) return;
  e.preventDefault();
  sessionStorage.setItem('reloaded', Date.now());
  window.location.reload();
});
createRoot(document.getElementById('root')).render(<StrictMode><Root /></StrictMode>);
