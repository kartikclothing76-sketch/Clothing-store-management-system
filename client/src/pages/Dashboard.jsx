import { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Box, ChartColumnIncreasing, ClipboardList, Package, ReceiptText, Shirt, ShoppingBag, ShoppingCart, TriangleAlert, Trophy, UserRound, Users, Zap } from 'lucide-react';
import rail from '../assets/rail.jpg';
import { useBrand } from '../brand';
import promo from '../assets/promo.jpg';
import { AreaChart, Donut, Spark } from '../charts';
import { Table, dateTime, isBoss, rupees, useApp, useData, usePoll } from '../ui';

const count = (n) => Number(n || 0).toLocaleString('en-IN');
const PERIODS = { week: ['This week', 'last week'], month: ['This month', 'last month'], year: ['This year', 'last year'] };

const ago = (d) => {
  const min = Math.max(0, Math.round((Date.now() - new Date(d)) / 60000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${Math.floor(min / 60)} h ago`;
  return dateTime(d);
};

/** Change against a baseline; says nothing misleading when there is no baseline. */
function Trend({ now, before, than }) {
  if (!before) return <span className="trend flat">No earlier data</span>;
  const pct = ((now - before) / before) * 100;
  return <span className={`trend ${pct < 0 ? 'down' : 'up'}`}>{pct < 0 ? '↓' : '↑'} {Math.abs(pct).toFixed(1)}%{than && <em> {than}</em>}</span>;
}

function Stat({ to, icon: Icon, tone, color, label, value, note, series }) {
  return (
    <Link className="stat" to={to}>
      <span className={`chip ${tone}`}><Icon size={26} /></span>
      <div><span>{label}</span><b>{value}</b>{note}</div>
      {series && <Spark values={series} color={color} />}
    </Link>
  );
}

const Card = ({ icon: Icon, title, to, extra, className = '', children }) => (
  <section className={className}>
    <div className="head">
      <Icon size={22} className="accent" /><h2>{title}</h2>
      {extra}
      {to && <Link to={to}>View all <ArrowRight size={15} /></Link>}
    </div>
    {children}
  </section>
);

const ACTIVITY = { bill: [ShoppingCart, 'blue'], stock: [Package, 'green'], request: [ClipboardList, 'orange'], staff: [UserRound, 'purple'] };

export default function Dashboard() {
  const brand = useBrand();
  const { user } = useApp();
  const [period, setPeriod] = useState('month');
  const dash = useData(`/dashboard?period=${period}`);
  const activity = useData('/activity');
  const alerts = useData(user.role === 'shopkeeper' ? null : '/alerts');
  const [all, setAll] = useState(false);

  const refresh = useCallback(() => { dash.reload(); activity.reload(); alerts.reload(); }, [dash.reload, activity.reload, alerts.reload]);
  usePoll(refresh);

  const d = dash.data;
  const sells = isBoss(user) || user.role === 'shopkeeper';
  const [periodName, before] = PERIODS[period];
  const s = d?.sales;
  const st = d?.stock;
  const lines = st ? st.available + st.low + st.out : 0;
  const label = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', ...(period === 'year' ? { month: 'short' } : { day: 'numeric', month: 'short' }) });
  const feed = activity.data?.slice(0, all ? 20 : 5);

  return (
    <>
      <div className="hero">
        <div>
          <h1>Welcome Back,<strong>{user.name} <span aria-hidden="true">👋</span></strong></h1>
          <p>Here’s what’s happening in your {brand.store} today.</p>
        </div>
        <p className="script">{brand.slogan[0]}<br />{brand.slogan[1]}</p>
        <img src={rail} alt="" className="deco" />
      </div>
      {dash.error && <p className="error">{dash.error}</p>}

      <div className="stats">
        {sells && <Stat to="/reports" icon={ShoppingCart} tone="orange" color="#fd7e14" label={`Sales · ${periodName.toLowerCase()}`}
          value={s ? rupees(s.current.sales) : '–'} note={s && <Trend now={s.current.sales} before={s.previous.sales} />} series={s?.series.map((r) => r.sales)} />}
        <Stat to="/stock" icon={Box} tone="blue" color="#2f80ed" label="Total stock (pieces)" value={st ? count(st.pieces) : '–'}
          note={st && <Trend now={st.pieces} before={st.openingPieces} />} series={st?.trend} />
        {sells && <Stat to="/bills" icon={Users} tone="purple" color="#8b5cf6" label="Phone customers" value={s ? count(s.current.customers) : '–'}
          note={s && <Trend now={s.current.customers} before={s.previous.customers} />} series={s?.series.map((r) => r.customers)} />}
        {sells && <Stat to="/bills" icon={ShoppingBag} tone="green" color="#10b981" label="Total orders" value={s ? count(s.current.orders) : '–'}
          note={s && <Trend now={s.current.orders} before={s.previous.orders} />} series={s?.series.map((r) => r.orders)} />}
        {!sells && <Stat to="/stock" icon={TriangleAlert} tone="orange" label="Low stock alerts" value={alerts.data?.length ?? '–'} />}
        {user.role === 'shop_storage' && <Stat to="/requests" icon={ClipboardList} tone="purple" label="Pending requests" value={d?.pendingRequests ?? '–'} />}
      </div>

      <div className={`grid ${sells ? '' : 'nosales'}`}>
        {sells && (
          <Card icon={ChartColumnIncreasing} title="Sales overview" className="overview" extra={
            <select aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value)}>
              {Object.entries(PERIODS).map(([v, [name]]) => <option key={v} value={v}>{name}</option>)}
            </select>}>
            {s && (
              <>
                <div className="headline"><b>{rupees(s.current.sales)}</b><Trend now={s.current.sales} before={s.previous.sales} than={`than the same days ${before}`} /></div>
                <AreaChart format={rupees} points={s.series.map((r) => ({ label: label(r.date), value: r.sales }))} />
              </>
            )}
          </Card>
        )}
        <Card icon={Box} title="Stock status" to="/stock" className="status">
          {st && (
            <div className="donutwrap">
              <Donut centre={lines ? `${Math.round(((st.available + st.low) / lines) * 100)}%` : '–'} caption="In stock" parts={[
                { label: 'Available', value: st.available, color: '#16b378' },
                { label: 'Low stock', value: st.low, color: '#fd8a14' },
                { label: 'Out of stock', value: st.out, color: '#fa5252' },
              ]} />
              <ul>
                <li><i style={{ background: '#16b378' }} />Available<b>{count(st.available)}</b></li>
                <li><i style={{ background: '#fd8a14' }} />Low (under 10)<b>{count(st.low)}</b></li>
                <li><i style={{ background: '#fa5252' }} />Out of stock<b>{count(st.out)}</b></li>
              </ul>
            </div>
          )}
          <p className="muted small">Counted as item lines per location.</p>
        </Card>
        <Card icon={Zap} title="Recent activity" className="activity" extra={
          activity.data?.length > 5 && <button className="link" onClick={() => setAll(!all)}>{all ? 'Show less' : 'View all'}</button>}>
          {activity.error && <p className="error">{activity.error}</p>}
          {feed && !feed.length && <p className="muted">Nothing has happened yet.</p>}
          <ul>
            {feed?.map((a) => {
              const [Icon, tone] = a.type === 'bill' ? [ReceiptText, 'blue'] : ACTIVITY[a.type];
              return (
                <li key={a.id}>
                  <span className={`chip small ${tone}`}><Icon size={17} /></span>
                  <div><b>{a.title}</b><small>{a.amount != null ? rupees(a.amount) : a.detail} • {ago(a.at)}</small></div>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>

      <div className={`bottom ${sells ? '' : 'nosales'}`}>
        {sells && (
          <Card icon={Trophy} title={`Best selling products · ${periodName.toLowerCase()}`} to="/reports">
            {s && !s.best.length && <p className="muted">No sales yet in this period.</p>}
            <div className="best">
              {s?.best.map((p) => (
                <div key={`${p.id}-${p.name}`}>
                  <span><Shirt size={44} strokeWidth={1.3} /></span>
                  <b>{p.name}</b><small>{count(p.sold)} sold · {p.category}</small>
                </div>
              ))}
            </div>
          </Card>
        )}
        <aside className="promo">
          <div>
            <h2>Grow Your Business</h2>
            <p>Manage your store smarter with {brand.name}.</p>
            <Link className="button" to="/help">Explore features <ArrowRight size={16} /></Link>
          </div>
          <img src={promo} alt="" />
        </aside>
      </div>

      {alerts.data?.length > 0 && (
        <Card icon={TriangleAlert} title="Low stock notifications" to="/stock">
          <Table rows={alerts.data} columns={[
            ['Shop', 'shop_name'],
            ['Where', (a) => (a.location === 'shop' ? 'Shop floor (below 10)' : 'Shop storage (below 100)')],
            ['Category', 'category'],
            ['Pieces left', (a) => <b className="low">{a.qty}</b>],
            ['Since', (a) => dateTime(a.created_at)],
          ]} />
        </Card>
      )}
    </>
  );
}
