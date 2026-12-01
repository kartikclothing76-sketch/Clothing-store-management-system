import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { api, qs } from './api';
import { isBoss, today, useAction, useApp } from './ui';

export function ExportButton({ url, label = 'Export to Excel' }) {
  const [run, busy] = useAction();
  return <button type="button" className="ghost no-print" disabled={busy} onClick={() => run(() => api.download(url))}><Download size={16} /> {label}</button>;
}

/** Everything for one month or year in a single Excel file. */
export function AllData() {
  const [kind, setKind] = useState('month');
  const [month, setMonth] = useState(today().slice(0, 7));
  const thisYear = Number(today().slice(0, 4));
  const [year, setYear] = useState(String(thisYear));
  const [run, busy] = useAction();
  const choice = kind === 'month' ? { month } : { [kind]: year };
  return (
    <section className="no-print">
      <h2>Download all data</h2>
      <p className="muted">Bills, returns, cash counter, stock, requests, salary, leave and employees in one Excel file. The month and year that just ended are emailed to the owner automatically.</p>
      <div className="bar">
        <label>For
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="month">One month</option><option value="year">Calendar year</option><option value="fy">Financial year (Apr–Mar)</option>
          </select>
        </label>
        {kind === 'month'
          ? <label>Month<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
          : <label>{kind === 'fy' ? 'Starting in April of' : 'Year'}
            <select value={year} onChange={(e) => setYear(e.target.value)}>
              {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={thisYear - n}>{thisYear - n}</option>)}
            </select>
          </label>}
        <button type="button" disabled={busy} onClick={() => run(() => api.download(`/export/period${qs(choice)}`))}>Download</button>
        <button type="button" className="ghost" disabled={busy} onClick={() => run(() => api.post('/export/email', choice), 'Sent to your email')}>Email it to me</button>
      </div>
    </section>
  );
}

/** When a month or year has ended, an owner's or admin's app downloads its file by itself, once on each device. */
export function useAutoDownload() {
  const { user, toast } = useApp();
  useEffect(() => {
    if (!isBoss(user)) return undefined;
    const timer = setTimeout(async () => {
      try {
        for (const due of await api.get('/export/due')) {
          const mark = `downloaded:${user.id}:${due.key}`;
          if (localStorage.getItem(mark)) continue;
          localStorage.setItem(mark, '1'); // set first, so two open tabs do not both download
          try { await api.download(`/export/period${qs(due.month ? { month: due.month } : { year: due.year })}`); }
          catch (e) { localStorage.removeItem(mark); throw e; }
          toast(`Data file for ${due.month || due.year} downloaded`);
        }
      } catch (e) { console.warn('Automatic download did not run:', e.message); }
    }, 4000);
    return () => clearTimeout(timer);
  }, [user.id]);
}
