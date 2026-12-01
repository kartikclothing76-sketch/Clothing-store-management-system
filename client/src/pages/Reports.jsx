import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs } from '../api';
import { PageHead, DangerModal, ShopPicker, Table, dateTime, isBoss, rupees, today, useAction, useApp, useData, useShop } from '../ui';
import { AllData } from '../download';

export default function Reports() {
  const [shop, setShop] = useShop();
  const { user, toast } = useApp();
  const [clearing, setClearing] = useState(false);
  const [period, setPeriod] = useState('day');
  const [on, setOn] = useState(today());
  const [run] = useAction();
  const url = `/reports/sales${qs({ period, date: on, shop_id: shop })}`;
  const { data, error, reload } = useData(on ? url : null);
  const max = Math.max(1, ...(data?.timeline || []).map((t) => t.total));
  return (
    <>
      <PageHead title="Sales reports" />
      <div className="bar no-print">
        <ShopPicker value={shop} onChange={setShop} all />
        <label>Period
          <select value={period} onChange={(e) => setPeriod(e.target.value)}>
            <option value="day">Day</option><option value="week">Week (Mon–Sun)</option><option value="month">Month</option>
            <option value="year">Calendar year</option><option value="fy">Financial year (Apr–Mar)</option>
          </select>
        </label>
        <label>Containing date<input type="date" value={on} onChange={(e) => setOn(e.target.value)} /></label>
        <button onClick={() => window.print()}>Print</button>
        <button onClick={() => run(() => api.download(`${url}&format=xlsx`))}>Export to Excel</button>
        {user.role === 'admin' && <button className="ghost danger" onClick={() => setClearing(true)}>Delete all sales data</button>}
      </div>
      {clearing && (
        <DangerModal title="Delete all sales data" action="Yes, delete every bill" onClose={() => setClearing(false)}
          onConfirm={async () => { const r = await api.post('/admin/clear-sales', { confirm: 'DELETE' }); setClearing(false); reload(); toast(`${r.deleted} bills deleted`); }}>
          <p>This permanently deletes <b>every bill and credit note of every shop</b>, for all dates, whatever is selected above. Stock quantities do not change. It cannot be undone.</p>
          <p className="error">GST law normally requires you to keep sales records for several years. Download a copy first.</p>
          <p><button type="button" className="ghost" onClick={() => run(() => api.download('/admin/sales-backup'))}>Download backup (Excel)</button></p>
        </DangerModal>
      )}
      {isBoss(user) && <AllData />}
      {error && <p className="error">{error}</p>}
      {data && (
        <>
          <p className="muted">{data.from} to {data.to}</p>
          <div className="cards">
            <div className="card"><span>Net sales</span><b>{rupees(data.summary.total)}</b></div>
            <div className="card"><span>Cash sales</span><b>{rupees(data.payments.cash)}</b></div>
            <div className="card"><span>Digital sales</span><b>{rupees(data.payments.digital)}</b><small>UPI {rupees(data.payments.upi)} · Card {rupees(data.payments.card)}</small></div>
            {data.payments.exchange !== 0 && <div className="card"><span>Exchange returns</span><b>− {rupees(data.payments.exchange)}</b><small>No money paid back</small></div>}
            <div className="card"><span>Bills</span><b>{data.summary.bills}</b></div>
            <div className="card"><span>GST collected</span><b>{rupees(data.summary.cgst + data.summary.sgst + data.summary.igst)}</b><small>CGST {rupees(data.summary.cgst)} · SGST {rupees(data.summary.sgst)} · IGST {rupees(data.summary.igst)}</small></div>
            <div className="card"><span>Discount given</span><b>{rupees(data.summary.discount)}</b></div>
            <div className="card"><span>Returns</span><b>{rupees(data.summary.returned)}</b><small>Already taken off net sales</small></div>
          </div>
          <section>
            <h2>Sales over time</h2>
            {!data.timeline.length && <p className="muted">No sales in this period.</p>}
            {data.timeline.map((t) => (
              <div className="hbar" key={t.label}><span>{t.label}</span><div><i style={{ width: `${(Math.max(0, t.total) / max) * 100}%` }} /></div><span>{rupees(t.total)}</span></div>
            ))}
          </section>
          <section>
            <h2>By category</h2>
            <Table rows={data.byCategory} columns={[['Category', 'label'], ['Pieces', 'qty'], ['Sales', (r) => rupees(r.total)]]} />
          </section>
          {data.returns.length > 0 && (
            <section>
              <h2>Returns (credit notes)</h2>
              <Table rows={data.returns} columns={[
                ['Credit note', (r) => <Link to={`/returns/${r.id}`}>{r.credit_no}</Link>], ['Date', (r) => dateTime(r.created_at)],
                ['Against bill', 'bill_no'], ['Shop', 'shop_name'], ['Refund by', 'refund_mode'], ['Amount', (r) => rupees(r.total)],
              ]} />
            </section>
          )}
          <section>
            <h2>Bills</h2>
            {data.summary.bills > data.bills.length && <p className="muted">Showing the latest {data.bills.length}. Export to Excel for all.</p>}
            <Table rows={data.bills} columns={[
              ['Bill no', (b) => <Link to={`/bills/${b.id}`}>{b.bill_no}</Link>], ['Date', (b) => dateTime(b.created_at)], ['Shop', 'shop_name'],
              ['Customer', (b) => b.customer_name || 'Walk-in'], ['Payment', 'payment_mode'], ['Total', (b) => (b.status === 'cancelled' ? <span className="pill red">Cancelled</span> : rupees(b.total))],
            ]} />
          </section>
        </>
      )}
    </>
  );
}
