import { Link, useParams } from 'react-router-dom';
import { dateTime, rupees, useData } from '../ui';

export default function CreditNote() {
  const { id } = useParams();
  const { data: n, error } = useData(`/returns/${id}`);
  if (error) return <p className="error">{error}</p>;
  if (!n) return <p className="muted">Loading…</p>;
  const inter = Boolean(n.supply_state);
  return (
    <>
      <div className="bar no-print">
        <Link className="button ghost" to={`/bills/${n.bill_id}`}>Back to bill</Link>
        <button onClick={() => window.print()}>Print / Save as PDF</button>
      </div>
      <article className="invoice a4">
        <header>
          <h2>{n.shop_name}</h2>
          <div>{n.shop_address}</div>
          {n.shop_gstin && <div>GSTIN: {n.shop_gstin}</div>}
          <h3>CREDIT NOTE</h3>
        </header>
        <div className="meta">
          <span>No: {n.credit_no}</span><span>{dateTime(n.created_at)}</span>
          <span>Against invoice: {n.bill_no}</span><span>Invoice date: {dateTime(n.bill_date)}</span>
          <span>Customer: {n.customer_name || 'Walk-in'} {n.customer_phone}</span><span>Refund by: {n.refund_mode}</span>
          {inter && <><span>Delivered to: {n.delivery_address}</span><span>Place of supply: {n.supply_state_name} ({n.supply_state})</span></>}
          <span>Reason: {n.reason}</span>
        </div>
        <div className="scroll">
          <table>
            <thead><tr><th>Item</th><th>HSN</th><th>Qty</th><th>Taxable</th><th>GST %</th>{inter ? <th>IGST</th> : <><th>CGST</th><th>SGST</th></>}<th>Amount</th></tr></thead>
            <tbody>
              {n.items.map((i) => (
                <tr key={i.id}><td>{i.name}</td><td>{i.hsn}</td><td>{i.qty}</td><td>{i.taxable.toFixed(2)}</td><td>{i.gst_rate}</td>
                  {inter ? <td>{i.igst.toFixed(2)}</td> : <><td>{i.cgst.toFixed(2)}</td><td>{i.sgst.toFixed(2)}</td></>}<td>{i.total.toFixed(2)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <dl>
          <dt>Taxable value</dt><dd>{rupees(n.taxable)}</dd>
          {inter ? <><dt>IGST</dt><dd>{rupees(n.igst)}</dd></> : <><dt>CGST</dt><dd>{rupees(n.cgst)}</dd><dt>SGST</dt><dd>{rupees(n.sgst)}</dd></>}
          <dt><b>Total credit</b></dt><dd><b>{rupees(n.total)}</b></dd>
        </dl>
      </article>
    </>
  );
}
