import { useState } from 'react';
import { api, qs } from '../api';
import { PageHead, Form, Modal, ShopPicker, Table, rupees, today, useAction, useApp, useData, useShop } from '../ui';
import { ExportButton } from '../download';

const FIELDS = [
  { name: 'code', label: 'Employee code', required: true },
  { name: 'name', label: 'Name', required: true },
  { name: 'phone', label: 'Phone' },
  { name: 'designation', label: 'Designation' },
  { name: 'salary', label: 'Monthly salary (₹)', type: 'number', min: 0, step: '0.01', required: true },
  { name: 'paid_leaves', label: 'Paid leaves per month', type: 'number', min: 0, max: 31, default: 2 },
  { name: 'join_date', label: 'Joining date', type: 'date', required: true },
  { name: 'basic', label: 'Basic + DA, for PF/ESI (blank = full salary)', type: 'number', min: 0, step: '0.01' },
  { name: 'pf', label: 'Deduct PF', options: [['false', 'No'], ['true', 'Yes']], default: 'false', required: true },
  { name: 'eps', label: 'Pension (EPS) member', options: [['true', 'Yes'], ['false', 'No']], default: 'true', required: true, show: (v) => String(v.pf) === 'true' },
  { name: 'esi', label: 'Deduct ESI (wages up to ₹21,000)', options: [['false', 'No'], ['true', 'Yes']], default: 'false', required: true },
];

export default function Employees() {
  const { toast } = useApp();
  const [shop, setShop] = useShop();
  const list = useData(`/employees${qs({ shop_id: shop })}`);
  const [modal, setModal] = useState(null);
  const [run, busy] = useAction();
  const done = (message) => { setModal(null); list.reload(); toast(message); };

  const upload = (e) => {
    e.preventDefault();
    const body = new FormData();
    body.append('shop_id', shop);
    body.append('file', e.target.file.files[0]);
    run(async () => { const r = await api.post('/employees-bulk', body); done(`${r.added} employees added`); });
  };

  return (
    <>
      <PageHead title="Employees & leave" />
      <div className="bar">
        <ShopPicker value={shop} onChange={setShop} all />
        <button disabled={!shop} onClick={() => setModal({ type: 'add' })}>Add employee</button>
        <button disabled={!shop} onClick={() => setModal({ type: 'bulk' })}>Bulk add from Excel</button>
        <ExportButton url={`/export/employees${qs({ shop_id: shop })}`} />
        {!shop && <span className="muted">Select a shop to add employees.</span>}
      </div>
      <Table rows={list.data} error={list.error} empty="No employees yet." columns={[
        ['Code', 'code'], ['Name', 'name'], ['Shop', 'shop_name'], ['Designation', 'designation'], ['Phone', 'phone'],
        ['Salary', (e) => rupees(e.salary)], ['Paid leaves', 'paid_leaves'], ['Joined', 'join_date'],
        ['PF / ESI', (e) => [e.pf && 'PF', e.esi && 'ESI'].filter(Boolean).join(', ') || '—'],
        ['Status', (e) => (e.left_date ? `Left ${e.left_date}` : 'Active')],
        ['', (e) => (
          <div className="actions">
            <button onClick={() => setModal({ type: 'leave', employee: e })}>Leave</button>
            <button className="ghost" onClick={() => setModal({ type: 'edit', employee: e })}>Edit</button>
            {!e.left_date && <button className="ghost" onClick={() => setModal({ type: 'left', employee: e })}>Remove</button>}
          </div>
        )],
      ]} />

      {(modal?.type === 'add' || modal?.type === 'edit') && (
        <Modal title={modal.type === 'add' ? 'Add employee' : `Edit ${modal.employee.name}`} onClose={() => setModal(null)}>
          <Form fields={FIELDS} initial={modal.employee} onSubmit={async (v) => {
            if (modal.type === 'add') await api.post('/employees', { ...v, shop_id: shop });
            else await api.put(`/employees/${modal.employee.id}`, v);
            done('Saved');
          }} />
        </Modal>
      )}
      {modal?.type === 'bulk' && (
        <Modal title="Bulk add employees" onClose={() => setModal(null)}>
          <p>1. Download the template. 2. Fill one employee per row and delete the sample row. 3. Upload it.</p>
          <button className="ghost" onClick={() => run(() => api.download('/employees-template'))}>Download template</button>
          <form className="form" onSubmit={upload}>
            <label>Excel file (.xlsx)<input type="file" name="file" accept=".xlsx" required /></label>
            <button disabled={busy}>Upload</button>
          </form>
        </Modal>
      )}
      {modal?.type === 'left' && (
        <Modal title={`Remove ${modal.employee.name}`} onClose={() => setModal(null)}>
          <p className="muted">Leave and salary history are kept.</p>
          <Form submit="Remove employee" fields={[{ name: 'date', label: 'Last working day', type: 'date', default: today(), required: true }]}
            onSubmit={async (v) => { await api.del(`/employees/${modal.employee.id}${qs(v)}`); done('Employee removed'); }} />
        </Modal>
      )}
      {modal?.type === 'leave' && <Leave employee={modal.employee} onClose={() => setModal(null)} />}
    </>
  );
}

function Leave({ employee, onClose }) {
  const { toast } = useApp();
  const leaves = useData(`/employees/${employee.id}/leaves`);
  const [run] = useAction();
  const [round, setRound] = useState(0);
  return (
    <Modal title={`Leave: ${employee.name}`} onClose={onClose}>
      <Form key={round} submit="Record leave" fields={[
        { name: 'from_date', label: 'From', type: 'date', required: true },
        { name: 'half_day', label: 'Length', options: [['false', 'Full day(s)'], ['true', 'Half day']], default: 'false', required: true },
        { name: 'to_date', label: 'To', type: 'date', required: true, show: (v) => v.half_day !== 'true' },
        { name: 'reason', label: 'Reason' },
      ]} onSubmit={async (v) => { await api.post(`/employees/${employee.id}/leaves`, v.half_day === 'true' ? { ...v, to_date: v.from_date } : v); setRound(round + 1); leaves.reload(); toast('Leave recorded'); }} />
      <Table rows={leaves.data} error={leaves.error} empty="No leave recorded." columns={[
        ['From', 'from_date'], ['To', 'to_date'], ['Length', (l) => (l.half_day ? 'Half day' : 'Full')], ['Reason', 'reason'],
        ['', (l) => <button className="ghost" onClick={() => run(async () => { await api.del(`/leaves/${l.id}`); leaves.reload(); }, 'Leave removed')}>Delete</button>],
      ]} />
    </Modal>
  );
}
