import { useState } from 'react';
import { api, qs } from '../api';
import { CashDialog } from '../cash';
import { PageHead, ShopPicker, Table, dateTime, rupees, today, useAction, useData, useShop } from '../ui';

export default function Cash() {
  const [shop, setShop] = useShop();
  const [day, setDay] = useState(today());
  const [dialog, setDialog] = useState(null);
  const [run, busy] = useAction();
  const cash = useData(shop && day ? `/cash${qs({ shop_id: shop, date: day })}` : null);
  const d = cash.data;
  const isToday = day === today();
  const cards = d && [
    ['Opening cash', d.opening, 'Carried from the day before'],
    ['Cash sales', d.sale + d.cancel + d.kept, 'Cancelled bills already taken off'],
    ['Cash added', d.add, 'Not from sales'],
    ['Refunds', d.refund, 'Returns paid in cash'],
    ['Expenses', d.expense, 'Miscellaneous'],
    ['Taken out', d.take, 'Removed from the counter'],
    [isToday ? 'In the counter now' : 'Closing cash', d.closing, 'Carries to the next day'],
  ];
  return (
    <>
      <PageHead title="Cash counter" />
      <div className="bar">
        <ShopPicker value={shop} onChange={setShop} />
        <label>Day<input type="date" value={day} max={today()} onChange={(e) => setDay(e.target.value)} /></label>
        {shop && (
          <>
            <button type="button" onClick={() => setDialog('add')}>Add cash</button>
            <button type="button" onClick={() => setDialog('expense')}>Misc expense</button>
            <button type="button" onClick={() => setDialog('take')}>Take cash (day end)</button>
            <button type="button" className="ghost" disabled={busy || !day}
              onClick={() => run(() => api.download(`/cash${qs({ shop_id: shop, month: day.slice(0, 7), format: 'xlsx' })}`))}>Export month to Excel</button>
          </>
        )}
      </div>
      {!shop && <p className="muted">Select a shop to see its cash counter.</p>}
      {cash.error && <p className="error">{cash.error}</p>}
      {shop && !d && !cash.error && <p className="muted">Loading…</p>}
      {d && shop && (
        <>
          {d.balance < 0 && <p className="error">The counter is below zero: cash was paid out that was never added. Use “Add cash” to correct it.</p>}
          <div className="cards">{cards.map(([label, value, note]) => <div className="card" key={label}><span>{label}</span><b>{value < 0 ? '− ' : ''}{rupees(Math.abs(value))}</b><small>{note}</small></div>)}</div>
          <section>
            <h2>Entries for this day</h2>
            <Table rows={d.entries} empty="No cash movement on this day." columns={[
              ['Time', (e) => dateTime(e.created_at)], ['Type', 'type'],
              ['Amount', (e) => <b className={e.amount < 0 ? 'error' : ''}>{e.amount < 0 ? '− ' : '+ '}{rupees(Math.abs(e.amount))}</b>],
              ['Details', 'note'], ['By', 'user_name'],
            ]} />
          </section>
        </>
      )}
      {dialog && <CashDialog kind={dialog} shop={shop} onClose={() => setDialog(null)} onDone={() => { setDay(today()); cash.reload(); }} />}
    </>
  );
}
