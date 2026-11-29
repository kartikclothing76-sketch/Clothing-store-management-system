import { useState } from 'react';
import { api, qs } from '../api';
import { PageHead, Form, Modal, DangerModal, ShopPicker, Table, dateTime, isBoss, useApp, useData, useShop } from '../ui';

const PLACES = { main: 'Main storage', storage: 'Shop storage', shop: 'Shop floor' };

export default function Stock() {
  const { user } = useApp();
  const tabs = isBoss(user) ? ['main', 'storage', 'shop'] : user.role === 'main_storage' ? ['main', 'storage'] : ['shop', 'storage'];
  const [place, setPlace] = useState(tabs[0]);
  const [shop, setShop] = useShop();
  const ready = place === 'main' || shop;
  return (
    <>
      <PageHead title="Stock" />
      <div className="tabs">{tabs.map((t) => <button key={t} className={t === place ? 'on' : ''} onClick={() => setPlace(t)}>{PLACES[t]}</button>)}</div>
      {place !== 'main' && <div className="bar"><ShopPicker value={shop} onChange={setShop} /></div>}
      {ready ? <Place key={`${place}-${shop}`} place={place} shop={place === 'main' ? '' : shop} /> : <p className="muted">Select a shop to see its stock.</p>}
    </>
  );
}

function Place({ place, shop }) {
  const { user, shops, toast } = useApp();
  const query = qs({ location: place, shop_id: shop });
  const stock = useData(`/stock${query}`);
  const history = useData(`/stock/history${query}`);
  const [action, setAction] = useState(null);
  const [clearing, setClearing] = useState(false);
  const [search, setSearch] = useState('');
  const boss = isBoss(user);

  const can = {
    receive: place === 'main' && (boss || user.role === 'main_storage'),
    send: (place === 'main' && (boss || user.role === 'main_storage')) || (place === 'storage' && (boss || user.role === 'shop_storage')),
    adjust: boss || (place === 'main' && user.role === 'main_storage') || (place === 'storage' && user.role === 'shop_storage'),
    request: place === 'shop' && (boss || user.role === 'shopkeeper'),
  };
  const done = (message) => { setAction(null); stock.reload(); history.reload(); toast(message); };

  const totals = Object.values((stock.data || []).reduce((acc, r) => {
    acc[r.category_id] ??= { category: r.category, qty: 0 };
    acc[r.category_id].qty += r.qty;
    return acc;
  }, {}));
  const limit = place === 'shop' ? 10 : place === 'storage' ? 100 : 0;

  const forms = {
    receive: (p) => ({
      title: 'Add stock from supplier',
      fields: [{ name: 'qty', label: 'Quantity', type: 'number', min: 1, required: true }, { name: 'note', label: 'Supplier / invoice note' }],
      save: (v) => api.post('/stock/receive', { ...v, product_id: p.product_id }),
    }),
    send: (p) => ({
      title: place === 'main' ? 'Send to a shop storage' : 'Send to shop floor',
      fields: [
        ...(place === 'main' ? [{ name: 'shop_id', label: 'Shop storage', required: true, options: shops.map((s) => [s.id, s.name]) }] : []),
        { name: 'qty', label: `Quantity (${p.qty} available)`, type: 'number', min: 1, max: p.qty, required: true },
        { name: 'note', label: 'Note' },
      ],
      save: (v) => api.post('/stock/transfer', { shop_id: shop, ...v, product_id: p.product_id, to: place === 'main' ? 'storage' : 'shop' }),
    }),
    adjust: (p) => ({
      title: 'Correct stock',
      fields: [{ name: 'delta', label: 'Change (use minus to reduce)', type: 'number', required: true }, { name: 'note', label: 'Reason (damage, recount…)', required: true }],
      save: (v) => api.post('/stock/adjust', { ...v, product_id: p.product_id, location: place, shop_id: shop }),
    }),
    request: (p) => ({
      title: 'Request stock from shop storage',
      fields: [{ name: 'qty', label: 'Quantity', type: 'number', min: 1, required: true }],
      save: (v) => api.post('/requests', { ...v, product_id: p.product_id, shop_id: shop }),
    }),
  };
  const form = action && forms[action.type](action.product);
  const rows = stock.data?.filter((r) => `${r.name} ${r.size} ${r.category} ${r.barcode}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <>
      <section>
        <h2>By category</h2>
        <div className="cards">
          {totals.map((t) => <div key={t.category} className={`card ${limit && t.qty < limit ? 'warn' : ''}`}><span>{t.category}</span><b>{t.qty}</b>{limit > 0 && t.qty < limit && <small>Low: below {limit}</small>}</div>)}
        </div>
      </section>
      <section>
        <h2>Items</h2>
        <input placeholder="Search item, size, category or barcode" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Table rows={rows} error={stock.error} empty="No products. Add them under Categories & products." columns={[
          ['Category', 'category'], ['Item', 'name'], ['Size', 'size'], ['Pieces', (r) => <b>{r.qty}</b>],
          ['', (p) => (
            <div className="actions">
              {can.receive && <button onClick={() => setAction({ type: 'receive', product: p })}>Add stock</button>}
              {can.send && <button disabled={!p.qty} onClick={() => setAction({ type: 'send', product: p })}>Send</button>}
              {can.request && <button onClick={() => setAction({ type: 'request', product: p })}>Request</button>}
              {can.adjust && <button className="ghost" onClick={() => setAction({ type: 'adjust', product: p })}>Correct</button>}
            </div>
          )],
        ]} />
      </section>
      <section>
        <div className="bar">
          <h2>Recent movements</h2>
          {user.role === 'admin' && <button className="ghost danger" onClick={() => setClearing(true)}>Clear all movements</button>}
        </div>
        <Table rows={history.data} error={history.error} columns={[
          ['Date', (m) => dateTime(m.created_at)], ['Item', (m) => `${m.name} ${m.size}`], ['Type', 'kind'],
          ['Change', (m) => (m.change > 0 ? `+${m.change}` : m.change)], ['By', 'user_name'], ['Note', 'note'],
        ]} />
      </section>
      {clearing && (
        <DangerModal title="Clear all stock movements" action="Yes, clear all movements" onClose={() => setClearing(false)}
          onConfirm={async () => { const r = await api.post('/admin/clear-movements', { confirm: 'DELETE' }); setClearing(false); history.reload(); toast(`${r.deleted} movements cleared`); }}>
          <p>This permanently deletes the movement history of <b>all shops and all storage places</b>. Stock quantities do not change. It cannot be undone.</p>
        </DangerModal>
      )}
      {form && (
        <Modal title={`${form.title}: ${action.product.name} ${action.product.size}`} onClose={() => setAction(null)}>
          <Form fields={form.fields} onSubmit={async (v) => { await form.save(v); done(action.type === 'request' ? 'Request sent' : 'Stock updated'); }} />
        </Modal>
      )}
    </>
  );
}
