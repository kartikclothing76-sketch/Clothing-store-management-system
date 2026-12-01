import { useEffect, useState } from 'react';
import { api, qs } from './api';
import { Form, Modal, rupees, useApp } from './ui';

const KINDS = {
  expense: { title: 'Miscellaneous expense', note: 'What was the money used for?', required: true, done: 'Expense taken from the cash counter' },
  add: { title: 'Add cash (not a sale)', note: 'Where is it from?', required: true, done: 'Cash added' },
  take: { title: 'Take cash out (day end)', note: 'Note (who took it, bank deposit…)', done: 'Cash taken out. The rest carries forward.' },
};

/** Put money into, or take it out of, a shop's cash counter. */
export function CashDialog({ kind, shop, onClose, onDone }) {
  const { toast } = useApp();
  const [balance, setBalance] = useState(null);
  const [error, setError] = useState('');
  const { title, note, required, done } = KINDS[kind];
  useEffect(() => { api.get(`/cash${qs({ shop_id: shop })}`).then((d) => setBalance(d.balance), (e) => setError(e.message)); }, [shop]);
  return (
    <Modal title={title} onClose={onClose}>
      {error && <p className="error">{error}</p>}
      {balance === null ? !error && <p className="muted">Loading…</p> : (
        <>
          <p>In the cash counter now: <b>{rupees(balance)}</b></p>
          <Form initial={{ amount: kind === 'take' && balance > 0 ? balance : '' }}
            fields={[{ name: 'amount', label: 'Amount (₹)', type: 'number', min: '0.01', step: '0.01', required: true },
              { name: 'note', label: note, required, maxLength: 200 }]}
            onSubmit={async (v) => { await api.post('/cash', { ...v, kind, shop_id: shop }); toast(done); onDone?.(); onClose(); }} />
        </>
      )}
    </Modal>
  );
}
