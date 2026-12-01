import { api, qs } from '../api';
import { PageHead, ShopPicker, Table, dateTime, isBoss, useAction, useApp, useData, useShop } from '../ui';
import { ExportButton } from '../download';

export default function Requests() {
  const { user } = useApp();
  const [shop, setShop] = useShop();
  const list = useData(`/requests${qs({ shop_id: shop })}`);
  const [run, busy] = useAction();
  const handles = isBoss(user) || user.role === 'shop_storage';
  const act = (r, action, qty) => run(async () => { await api.post(`/requests/${r.id}/${action}`, { qty }); list.reload(); },
    action === 'send' ? 'Stock sent to shop' : 'Request rejected');
  return (
    <>
      <PageHead title="Stock requests" />
      <p className="muted">Shop keepers raise requests from Stock → Shop floor → Request.</p>
      <div className="bar"><ShopPicker value={shop} onChange={setShop} all /><ExportButton url={`/export/requests${qs({ shop_id: shop })}`} /></div>
      <Table rows={list.data} error={list.error} empty="No requests yet." columns={[
        ['Date', (r) => dateTime(r.created_at)], ['Shop', 'shop_name'], ['Item', (r) => `${r.name} ${r.size}`], ['Asked', 'qty'],
        ['In shop storage', 'available'], ['By', 'user_name'],
        ['Status', (r) => (r.status === 'sent' ? `Sent ${r.sent_qty}` : r.status)],
        ['', (r) => handles && r.status === 'pending' && (
          <div className="actions">
            <button disabled={busy || !r.available} onClick={() => act(r, 'send', Math.min(r.qty, r.available))}>Send {Math.min(r.qty, r.available)}</button>
            <button className="ghost" disabled={busy} onClick={() => act(r, 'reject')}>Reject</button>
          </div>
        )],
      ]} />
    </>
  );
}
