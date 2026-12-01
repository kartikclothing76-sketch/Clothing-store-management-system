import { useState } from 'react';
import { api } from './api';
import { Modal, Table, isBoss, rupees, useAction, useApp, useData } from './ui';

const inside = (c) => c.items.map((i) => `${i.qty} × ${i.name} ${i.size}`.trim()).join(' + ');
const full = (c) => c.items.reduce((t, i) => t + i.price * i.qty, 0);

/** Products sold together for one price. */
export default function Combos({ products }) {
  const { user, toast } = useApp();
  const combos = useData('/combos');
  const [adding, setAdding] = useState(false);
  const [run] = useAction();
  const boss = isBoss(user);
  return (
    <section>
      <div className="bar"><h2>Combos</h2>{boss && <button type="button" onClick={() => setAdding(true)}>Add combo</button>}</div>
      <p className="muted">Sold on New bill for one price. Each item inside comes out of shop stock.</p>
      <Table rows={combos.data} error={combos.error} empty="No combos yet." columns={[
        ['Combo', 'name'], ['Items', inside], ['Separate price', (c) => rupees(full(c))], ['Combo price', (c) => <b>{rupees(c.price)}</b>],
        ['', (c) => boss && (
          <button type="button" className="ghost" onClick={() => window.confirm(`Remove combo ${c.name}?`)
            && run(async () => { await api.del(`/combos/${c.id}`); combos.reload(); toast('Combo removed'); })}>Remove</button>
        )],
      ]} />
      {adding && <AddCombo products={products} onClose={() => setAdding(false)} onDone={() => { setAdding(false); combos.reload(); toast('Combo saved'); }} />}
    </section>
  );
}

function AddCombo({ products, onClose, onDone }) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [rows, setRows] = useState([{ product_id: '', qty: 1 }, { product_id: '', qty: 1 }]);
  const [run, busy] = useAction();
  const change = (at, value) => setRows((all) => all.map((r, i) => (i === at ? { ...r, ...value } : r)));
  const total = rows.reduce((t, r) => t + (products.find((p) => p.id === Number(r.product_id))?.price || 0) * (Number(r.qty) || 0), 0);
  const submit = (e) => {
    e.preventDefault();
    run(async () => { await api.post('/combos', { name, price, items: rows.filter((r) => r.product_id) }); onDone(); });
  };
  return (
    <Modal title="Add combo" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>Combo name<input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
        {rows.map((r, at) => (
          <div className="comboline" key={at}>
            <label>Item {at + 1}
              <select required={at < 1} value={r.product_id} onChange={(e) => change(at, { product_id: e.target.value })}>
                <option value="">Choose product…</option>
                {products.map((p) => <option key={p.id} value={p.id}>{`${p.name} ${p.size}`.trim()} · {rupees(p.price)}</option>)}
              </select>
            </label>
            <label>Qty<input type="number" min="1" max="20" required value={r.qty} onChange={(e) => change(at, { qty: e.target.value })} /></label>
          </div>
        ))}
        <button type="button" className="ghost" disabled={rows.length >= 10} onClick={() => setRows((all) => [...all, { product_id: '', qty: 1 }])}>Add another item</button>
        <p className="muted">Separate price: <b>{rupees(total)}</b></p>
        <label>Combo price incl. GST (₹)<input type="number" min="1" step="0.01" required value={price} onChange={(e) => setPrice(e.target.value)} /></label>
        <button disabled={busy}>Save combo</button>
      </form>
    </Modal>
  );
}
