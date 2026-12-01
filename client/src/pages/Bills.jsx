import { useState } from 'react';
import { Link } from 'react-router-dom';
import { qs } from '../api';
import { PageHead, ShopPicker, Table, dateTime, rupees, useData, useShop } from '../ui';
import { ExportButton } from '../download';

export default function Bills() {
  const [shop, setShop] = useShop();
  const [search, setSearch] = useState('');
  const bills = useData(`/bills${qs({ shop_id: shop, q: search.trim() })}`);
  return (
    <>
      <PageHead title="Bills & invoices" />
      <section>
        <div className="bar">
          <ShopPicker value={shop} onChange={setShop} all />
          <label>Find a bill<input value={search} maxLength={60} placeholder="Bill number, customer or phone" onChange={(e) => setSearch(e.target.value)} /></label>
          <Link className="button" to="/billing">New bill</Link>
          <ExportButton url={`/export/bills${qs({ shop_id: shop })}`} />
        </div>
        <Table rows={bills.data} error={bills.error} empty="No bills found." columns={[
          ['Bill no', (b) => <Link to={`/bills/${b.id}`}>{b.bill_no}</Link>], ['Date', (b) => dateTime(b.created_at)], ['Shop', 'shop_name'],
          ['Customer', (b) => b.customer_name || 'Walk-in'], ['Phone', 'customer_phone'], ['Payment', 'payment_mode'], ['Total', (b) => <b className={b.status === 'cancelled' ? 'struck' : ''}>{rupees(b.total)}</b>],
          ['Status', (b) => (b.status === 'cancelled' ? <span className="pill red">Cancelled</span> : b.returned > 0 ? <span className="pill orange">Returned {rupees(b.returned)}</span> : <span className="pill green">Paid</span>)],
          ['', (b) => <Link className="button ghost" to={`/bills/${b.id}`}>Open</Link>],
        ]} />
        <p className="muted">Shows the latest 200 matching bills.</p>
      </section>
    </>
  );
}
