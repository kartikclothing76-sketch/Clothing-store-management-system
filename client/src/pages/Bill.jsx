import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { Fit, Form, Modal, Table, dateTime, rupees, today, useAction, useApp, useData } from '../ui';

export default function Bill() {
  const { id } = useParams();
  const { toast } = useApp();
  const { data: bill, error, reload } = useData(`/bills/${id}`);
  const [format, setFormat] = useState('a4');
  const [modal, setModal] = useState(null);
  const [run, busy] = useAction();
  // "Save & print" on the billing screen arrives here with ?print=1.
  const [params, setParams] = useSearchParams();
  const wantsPrint = params.get('print') === '1' && Boolean(bill);
  useEffect(() => {
    if (!wantsPrint) return undefined;
    const t = setTimeout(() => { setParams({}, { replace: true }); setTimeout(() => window.print(), 50); }, 300);
    return () => clearTimeout(t);
  }, [wantsPrint, setParams]);
  if (error) return <p className="error">{error}</p>;
  if (!bill) return <p className="muted">Loading…</p>;
  const thermal = format === 'thermal';
  const inter = Boolean(bill.supply_state);
  const cancelled = bill.status === 'cancelled';
  return (
    <>
      <div className="bar no-print">
        <Link className="button ghost" to="/billing">New bill</Link>
        <label>Layout
          <select value={format} onChange={(e) => setFormat(e.target.value)}>
            <option value="a4">A4 GST invoice</option>
            <option value="thermal">80 mm receipt</option>
          </select>
        </label>
        <button onClick={() => window.print()}>Print</button>
        <button disabled={busy} onClick={() => run(() => api.download(`/bills/${id}/pdf?format=${format}`))}>Save as PDF</button>
        {bill.can_return && <button className="ghost" onClick={() => setModal('return')}>Return items</button>}
        {bill.can_cancel && <button className="ghost danger" onClick={() => setModal('cancel')}>Cancel bill</button>}
      </div>
      <style>{`@media print { @page { size: ${thermal ? '80mm auto' : 'A4'}; margin: ${thermal ? '3mm' : '10mm'}; } }`}</style>
      {cancelled && <p className="stamp">CANCELLED · {dateTime(bill.cancelled_at)} · {bill.cancel_reason}</p>}
      <article className={`invoice ${format}`}>
        <header>
          <h2>{bill.shop_name}</h2>
          <div>{bill.shop_address}</div>
          {bill.shop_phone && <div>Phone: {bill.shop_phone}</div>}
          {bill.shop_gstin && <div>GSTIN: {bill.shop_gstin}</div>}
          <h3>TAX INVOICE{cancelled && ' (CANCELLED)'}</h3>
        </header>
        <div className="meta">
          <span>No: {bill.bill_no}</span><span>{dateTime(bill.created_at)}</span>
          <span>Customer: {bill.customer_name || 'Walk-in'} {bill.customer_phone}</span><span>Paid by: {bill.payment_mode}</span>
          {inter && <><span>Deliver to: {bill.delivery_address}</span><span>Place of supply: {bill.supply_state_name} ({bill.supply_state})</span></>}
        </div>
        <Fit>
        <table>
          <thead>
            {thermal
              ? <tr><th>Item</th><th>Qty × MRP</th><th>Amount</th></tr>
              : <tr><th>Item</th><th>HSN</th><th>Qty</th><th>MRP</th><th>Disc.</th><th>Taxable</th><th>GST %</th>{inter ? <th>IGST</th> : <><th>CGST</th><th>SGST</th></>}<th>Amount</th></tr>}
          </thead>
          <tbody>
            {bill.items.map((i) => (thermal
              ? <tr key={i.id}><td>{i.name}<br /><small>HSN {i.hsn || '—'} · GST {i.gst_rate}%</small></td><td>{i.qty} × {i.price}</td><td>{i.total.toFixed(2)}</td></tr>
              : <tr key={i.id}><td>{i.name}</td><td>{i.hsn}</td><td>{i.qty}</td><td>{i.price.toFixed(2)}</td><td>{i.discount.toFixed(2)}</td><td>{i.taxable.toFixed(2)}</td><td>{i.gst_rate}</td>
                {inter ? <td>{i.igst.toFixed(2)}</td> : <><td>{i.cgst.toFixed(2)}</td><td>{i.sgst.toFixed(2)}</td></>}<td>{i.total.toFixed(2)}</td></tr>))}
          </tbody>
        </table>
        </Fit>
        <dl>
          {bill.discount > 0 && <><dt>Discount given</dt><dd>{rupees(bill.discount)}</dd></>}
          <dt>Taxable value</dt><dd>{rupees(bill.taxable)}</dd>
          {inter ? <><dt>IGST</dt><dd>{rupees(bill.igst)}</dd></> : <><dt>CGST</dt><dd>{rupees(bill.cgst)}</dd><dt>SGST</dt><dd>{rupees(bill.sgst)}</dd></>}
          <dt><b>Total</b></dt><dd><b>{rupees(bill.total)}</b></dd>
        </dl>
        <footer>Prices include GST. Thank you for shopping with us.</footer>
      </article>

      {bill.returns.length > 0 && (
        <section className="no-print" style={{ marginTop: 18 }}>
          <h2>Returns on this bill</h2>
          <Table rows={bill.returns} columns={[
            ['Credit note', (r) => <Link to={`/returns/${r.id}`}>{r.credit_no}</Link>], ['Date', (r) => dateTime(r.created_at)],
            ['Reason', 'reason'], ['Refund by', 'refund_mode'], ['Amount', (r) => rupees(r.total)],
          ]} />
        </section>
      )}

      {modal === 'cancel' && (
        <Modal title={`Cancel ${bill.bill_no}`} onClose={() => setModal(null)}>
          <p>All items go back into shop stock and the bill stops counting as a sale. This cannot be undone.</p>
          <Form submit="Cancel this bill" fields={[{ name: 'reason', label: 'Reason', required: true }]}
            onSubmit={async (v) => { await api.post(`/bills/${id}/cancel`, v); setModal(null); reload(); toast('Bill cancelled'); }} />
        </Modal>
      )}
      {modal === 'return' && <ReturnForm bill={bill} onClose={() => setModal(null)} />}
    </>
  );
}

function ReturnForm({ bill, onClose }) {
  const navigate = useNavigate();
  const [lines, setLines] = useState({});
  const [info, setInfo] = useState({ reason: '', refund_mode: 'Cash' });
  const [run, busy] = useAction();
  const items = bill.items.filter((i) => i.returned_qty < i.qty);
  const chosen = items.filter((i) => Number(lines[i.id]?.qty) > 0);
  const estimate = chosen.reduce((t, i) => t + (i.total * Number(lines[i.id].qty)) / i.qty, 0);
  const set = (itemId, change) => setLines((l) => ({ ...l, [itemId]: { restock: true, ...l[itemId], ...change } }));
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const { id } = await api.post(`/bills/${bill.id}/returns`, {
        ...info, items: chosen.map((i) => ({ bill_item_id: i.id, qty: lines[i.id].qty, restock: lines[i.id].restock })),
      });
      navigate(`/returns/${id}`);
    }, 'Return saved');
  };
  return (
    <Modal title={`Return items from ${bill.bill_no}`} onClose={onClose}>
      {today() > bill.credit_deadline && <p className="error">The date for reducing GST with a credit note ({bill.credit_deadline}) has passed. Ask your accountant before refunding tax.</p>}
      <form className="form" onSubmit={submit}>
        {items.map((i) => (
          <div className="returnline" key={i.id}>
            <span><b>{i.name}</b><small>{i.qty - i.returned_qty} of {i.qty} can be returned</small></span>
            <input type="number" min="0" max={i.qty - i.returned_qty} placeholder="0" aria-label={`Return quantity of ${i.name}`}
              value={lines[i.id]?.qty ?? ''} onChange={(e) => set(i.id, { qty: e.target.value })} />
            <label className="check"><input type="checkbox" checked={lines[i.id]?.restock ?? true} onChange={(e) => set(i.id, { restock: e.target.checked })} />Put back in stock</label>
          </div>
        ))}
        <p className="muted small">Untick “Put back in stock” for damaged pieces.</p>
        <label>Reason<input required maxLength={200} value={info.reason} onChange={(e) => setInfo({ ...info, reason: e.target.value })} /></label>
        <label>Money given back by
          <select value={info.refund_mode} onChange={(e) => setInfo({ ...info, refund_mode: e.target.value })}>
            <option>Cash</option><option>UPI</option><option>Card</option><option value="Exchange">Exchange (adjust in a new bill)</option>
          </select>
        </label>
        <div className="total"><span>Refund (about)</span><span>{rupees(estimate)}</span></div>
        <button disabled={busy || !chosen.length}>Create credit note</button>
      </form>
    </Modal>
  );
}
