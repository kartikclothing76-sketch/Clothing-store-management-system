import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Bell, ChevronDown, LogOut, Menu, Search, Settings, Headset } from 'lucide-react';
import { qs, session } from './api';
import { ROLE_NAMES, rupees, useData } from './ui';
import { Logo } from './ui';

export const signOut = () => { session.token = null; window.location.assign('/'); };
export const initials = (name) => name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

/** Close a popup on outside click or Escape. */
function usePopup() {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const away = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, []);
  return [open, setOpen, ref];
}

function SearchBox({ pages }) {
  const [term, setTerm] = useState('');
  const [query, setQuery] = useState('');
  const [open, setOpen, ref] = usePopup();
  const input = useRef(null);
  const navigate = useNavigate();
  useEffect(() => { const t = setTimeout(() => setQuery(term.trim()), 250); return () => clearTimeout(t); }, [term]);
  useEffect(() => {
    const key = (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current.focus(); } };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  const { data } = useData(query.length >= 2 ? `/search${qs({ q: query })}` : null);
  const has = (path) => pages.some((p) => p.path === path);
  const results = query.length < 2 ? [] : [
    ...pages.filter((p) => p.label.toLowerCase().includes(query.toLowerCase())).map((p) => ({ key: p.path, kind: 'Page', label: p.label, to: p.path })),
    ...(data?.bills || []).map((b) => ({ key: `b${b.id}`, kind: 'Bill', label: `${b.bill_no} · ${b.customer_name || 'Walk-in'} · ${rupees(b.total)}`, to: `/bills/${b.id}` })),
    ...(data?.products || []).map((p) => ({ key: `p${p.id}`, kind: 'Product', label: `${p.name} ${p.size} · ${p.category} · ${rupees(p.price)}`, to: has('/stock') ? '/stock' : '/catalog' })),
    ...(data?.employees || []).map((e) => ({ key: `e${e.id}`, kind: 'Employee', label: `${e.name} (${e.code})`, to: '/employees' })),
  ];
  const go = (to) => { setOpen(false); setTerm(''); setQuery(''); input.current.blur(); navigate(to); };
  return (
    <form className="search" ref={ref} onSubmit={(e) => { e.preventDefault(); if (results[0]) go(results[0].to); }}>
      <Search size={19} />
      <input ref={input} value={term} aria-label="Search" placeholder="Search products, bills, or anything…"
        onFocus={() => setOpen(true)} onChange={(e) => { setTerm(e.target.value); setOpen(true); }} />
      <kbd>Ctrl K</kbd>
      {open && query.length >= 2 && (
        <div className="popup results">
          {!results.length && <p className="muted">{data ? 'No matches.' : 'Searching…'}</p>}
          {results.map((r) => <button type="button" key={r.key} onClick={() => go(r.to)}><small>{r.kind}</small>{r.label}</button>)}
        </div>
      )}
    </form>
  );
}

function Notifications({ user }) {
  const [open, setOpen, ref] = usePopup();
  const alerts = useData(user.role === 'shopkeeper' ? null : '/alerts');
  useEffect(() => { const t = setInterval(alerts.reload, 30000); return () => clearInterval(t); }, [alerts.reload]);
  if (user.role === 'shopkeeper') return null;
  const list = alerts.data || [];
  return (
    <div className="menu" ref={ref}>
      <button className="round" aria-label={`Notifications (${list.length})`} onClick={() => setOpen(!open)}>
        <Bell size={20} />{list.length > 0 && <i>{list.length}</i>}
      </button>
      {open && (
        <div className="popup">
          <h3>Low stock alerts</h3>
          {!list.length && <p className="muted">All stock levels are healthy.</p>}
          {list.slice(0, 8).map((a) => (
            <Link key={a.id} to="/stock" onClick={() => setOpen(false)}>
              <b>{a.category}: {a.qty} left</b>
              <small>{a.shop_name} · {a.location === 'shop' ? 'shop floor' : 'shop storage'}</small>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function Account({ user, extra }) {
  const [open, setOpen, ref] = usePopup();
  return (
    <div className="menu" ref={ref}>
      <button className="account" aria-label="Account menu" onClick={() => setOpen(!open)}>
        <span className="avatar">{initials(user.name)}</span><ChevronDown size={16} />
      </button>
      {open && (
        <div className="popup">
          <h3>{user.name}</h3>
          <p className="muted">{ROLE_NAMES[user.role]}{user.shop_name && ` · ${user.shop_name}`}</p>
          {extra.map((p) => <Link key={p.path} to={p.path} onClick={() => setOpen(false)}>{p.label}</Link>)}
          <button type="button" onClick={signOut}>Sign out</button>
        </div>
      )}
    </div>
  );
}

export default function Layout({ user, pages, children }) {
  const [drawer, setDrawer] = useState(false);
  const { pathname } = useLocation();
  const requests = useData(pages.some((p) => p.path === '/requests') ? '/requests' : null);
  useEffect(() => { setDrawer(false); requests.reload(); }, [pathname, requests.reload]);
  useEffect(() => { const t = setInterval(requests.reload, 30000); return () => clearInterval(t); }, [requests.reload]);
  const pending = requests.data?.filter((r) => r.status === 'pending').length;
  const bottom = [{ path: '/settings', label: 'Settings', icon: Settings }, { path: '/help', label: 'Help & Support', icon: Headset }];
  const link = (p, extraClass) => {
    const Icon = p.icon;
    const active = p.also?.includes(pathname) ? ' active' : '';
    return (
      <NavLink key={p.path} to={p.path} end={p.path === '/'} className={({ isActive }) => `${extraClass || ''}${isActive ? ' active' : active}`}>
        <Icon size={20} /><span>{p.label}</span>
        {p.path === '/requests' && pending > 0 && <i className="badge">{pending}</i>}
      </NavLink>
    );
  };
  return (
    <div className="layout">
      {drawer && <div className="scrim no-print" onClick={() => setDrawer(false)} />}
      <nav className={`no-print ${drawer ? 'open' : ''}`}>
        <Logo />
        <div className="links">{pages.filter((p) => !p.hidden).map((p) => link(p))}</div>
        <div className="foot">
          {bottom.map((p) => link(p, 'minor'))}
          <div className="who">
            <span className="avatar">{initials(user.name)}</span>
            <div><b>{user.name}</b><small>{ROLE_NAMES[user.role]}{user.shop_name && ` · ${user.shop_name}`}</small></div>
            <button className="icon" aria-label="Sign out" title="Sign out" onClick={signOut}><LogOut size={19} /></button>
          </div>
        </div>
      </nav>
      <div className="content">
        <header className="topbar no-print">
          <button className="round burger" aria-label="Open menu" onClick={() => setDrawer(true)}><Menu size={20} /></button>
          <SearchBox pages={pages.filter((p) => !p.hidden)} />
          <div className="spacer" />
          <Notifications user={user} />
          <Account user={user} extra={bottom} />
        </header>
        <main>{children}</main>
      </div>
    </div>
  );
}
