import { useState } from 'react';
import { api, qs } from '../api';
import { PageHead, Modal, ShopPicker, Table, rupees, today, useAction, useData, useShop } from '../ui';

export default function Salary() {
  const [shop, setShop] = useShop();
  const [month, setMonth] = useState(today().slice(0, 7));
  const url = `/salary${qs({ month, shop_id: shop })}`;
  const list = useData(month ? url : null);
  const [open, setOpen] = useState(null);
  const [run, busy] = useAction();
  const total = (list.data || []).reduce((t, r) => t + r.net, 0);
  const pay = (r) => window.confirm(`Mark ${rupees(r.net)} as paid to ${r.name} for ${month}? Leave for this month will be locked.`)
    && run(async () => { await api.post(`/salary/${r.employee_id}/pay`, { month }); list.reload(); }, 'Marked as paid');

  return (
    <>
      <PageHead title="Salary & monthly reports" />
      <div className="bar no-print">
        <ShopPicker value={shop} onChange={setShop} all />
        <label>Month<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        <button onClick={() => window.print()}>Print report</button>
        <button onClick={() => run(() => api.download(`/salary${qs({ month, shop_id: shop, format: 'xlsx' })}`))}>Export to Excel</button>
      </div>
      <div className={open ? 'no-print' : ''}>
        <p>Report for <b>{month}</b> · {list.data?.length ?? 0} employees · Net payable <b>{rupees(total)}</b></p>
        <Table rows={list.data} error={list.error} empty="No employees worked in this month." columns={[
          ['Code', 'code'], ['Name', 'name'], ['Shop', 'shop_name'], ['Monthly', (r) => rupees(r.monthly_salary)],
          ['Days employed', 'employed_days'], ['Leave', 'leave_days'], ['Unpaid', 'unpaid_days'],
          ['Leave cut', (r) => rupees(r.deduction)], ['PF', (r) => rupees(r.pf_employee)], ['ESI', (r) => rupees(r.esi_employee)], ['Net', (r) => <b>{rupees(r.net)}</b>], ['Status', (r) => (r.paid_at ? 'Paid' : 'Due')],
          ['', (r) => (
            <div className="actions no-print">
              <button onClick={() => setOpen(r.employee_id)}>Report</button>
              {!r.paid_at && <button className="ghost" disabled={busy} onClick={() => pay(r)}>Mark paid</button>}
            </div>
          )],
        ]} />
      </div>
      {open && <Slip id={open} month={month} onClose={() => setOpen(null)} />}
    </>
  );
}

function Slip({ id, month, onClose }) {
  const { data: s, error } = useData(`/salary/${id}?month=${month}`);
  return (
    <Modal title="Employee monthly report" onClose={onClose}>
      {error && <p className="error">{error}</p>}
      {s && (
        <div>
          <h3>{s.name} ({s.code}) · {s.month}</h3>
          <p className="muted">{s.designation} · {s.shop_name}</p>
          <dl>
            <dt>Monthly salary</dt><dd>{rupees(s.monthly_salary)}</dd>
            <dt>Days employed</dt><dd>{s.employed_days} of {s.days_in_month}</dd>
            <dt>Leave taken</dt><dd>{s.leave_days} (paid quota {s.paid_leaves})</dd>
            <dt>Unpaid leave days</dt><dd>{s.unpaid_days}</dd>
            <dt>Earned</dt><dd>{rupees(s.earned)}</dd>
            <dt>Leave deduction</dt><dd>{rupees(s.deduction)}</dd>
            <dt>PF (employee share)</dt><dd>{rupees(s.pf_employee)}</dd>
            <dt>ESI (employee share)</dt><dd>{rupees(s.esi_employee)}</dd>
            <dt><b>Net salary</b></dt><dd><b>{rupees(s.net)}</b></dd>
            <dt>Status</dt><dd>{s.paid_at ? 'Paid' : 'Due'}</dd>
          </dl>
          {s.esi_over_limit && <p className="error no-print">Wages are above the ₹21,000 ESI limit. Check whether ESI should stop from the next contribution period (April or October).</p>}
          <h3>Employer contributions (not deducted from salary)</h3>
          <dl>
            <dt>PF to EPF</dt><dd>{rupees(s.pf_employer)}</dd>
            <dt>Pension (EPS)</dt><dd>{rupees(s.eps_employer)}</dd>
            <dt>EDLI + PF admin</dt><dd>{rupees(s.edli + s.pf_admin)}</dd>
            <dt>ESI</dt><dd>{rupees(s.esi_employer)}</dd>
            <dt><b>Total cost to employer</b></dt><dd><b>{rupees(s.employer_cost)}</b></dd>
          </dl>
          <h3>Leave in this month</h3>
          <Table rows={s.leaves} empty="No leave." columns={[['From', 'from_date'], ['To', 'to_date'], ['Length', (l) => (l.half_day ? 'Half day' : 'Full')], ['Reason', 'reason']]} />
          <button className="no-print" onClick={() => window.print()}>Print</button>
        </div>
      )}
    </Modal>
  );
}
