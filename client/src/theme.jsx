import { useRef, useState } from 'react';
import { api } from './api';
import { useBrand } from './brand';
import { Modal, useAction, useApp } from './ui';

const LOOKS = {
  clothing: { name: 'FashionStore', title: 'Clothing Store Manager', label: 'Clothing store' },
  books: { name: 'BookStore', title: 'Book Store Manager', label: 'Book store' },
};

/** Shrink a chosen picture to a small square PNG, so it can be stored and shown everywhere. */
async function squareLogo(file) {
  const bitmap = await createImageBitmap(file);
  const side = 256;
  const canvas = Object.assign(document.createElement('canvas'), { width: side, height: side });
  const cx = canvas.getContext('2d');
  const k = Math.min(side / bitmap.width, side / bitmap.height);
  cx.drawImage(bitmap, (side - bitmap.width * k) / 2, (side - bitmap.height * k) / 2, bitmap.width * k, bitmap.height * k);
  return canvas.toDataURL('image/png');
}

/** Admin: change the app into another kind of store. The old data is downloaded first, then removed. */
export function ThemeSwitch() {
  const brand = useBrand();
  const { toast } = useApp();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ theme: 'books', ...LOOKS.books, password: '', confirm: '' });
  const [logo, setLogo] = useState(null);
  const [run, busy] = useAction();
  const file = useRef(null);
  const set = (k) => (e) => setV((o) => ({ ...o, [k]: e.target.value }));
  const pick = (theme) => setV((o) => ({ ...o, theme, name: LOOKS[theme].name, title: LOOKS[theme].title }));
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const backup = await api.download('/admin/theme-backup'); // the file is saved before anything is deleted
      if (!backup) throw new Error('The backup could not be made, so nothing was changed');
      await api.post('/admin/change-theme', { ...v, logo, backup });
      toast('Theme changed. Your old data is in the file that was just downloaded.');
      setTimeout(() => window.location.assign('/'), 2000);
    });
  };
  return (
    <section className="killswitch">
      <h2>Change store theme</h2>
      <p className="muted">Now: <b>{brand.name}</b> · {brand.title}. Turn this app into another kind of store with its own name, title and logo.</p>
      <button type="button" className="delete" onClick={() => setOpen(true)}>Change theme…</button>
      {open && (
        <Modal title="Change store theme" onClose={() => setOpen(false)}>
          <form className="form" onSubmit={submit}>
            <label>Theme
              <select value={v.theme} onChange={(e) => pick(e.target.value)}>
                {Object.entries(LOOKS).map(([k, l]) => <option key={k} value={k}>{l.label}</option>)}
              </select>
            </label>
            <label>App name<input required maxLength={40} value={v.name} onChange={set('name')} /></label>
            <label>Title<input required maxLength={60} value={v.title} onChange={set('title')} /></label>
            <div className="logopick">
              <img src={logo || brand.logo} alt="" width="56" height="56" />
              <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden
                onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) run(async () => setLogo(await squareLogo(f))); }} />
              <button type="button" className="ghost" onClick={() => file.current.click()}>{logo ? 'Choose another logo' : 'Choose logo'}</button>
              {logo && <button type="button" className="ghost" onClick={() => setLogo(null)}>Keep current logo</button>}
            </div>
            <p>Pressing the button below <b>downloads a backup file (a zip of CSV files)</b> and then <b>permanently deletes every shop, user, product, stock record, bill, employee and log</b>. Only your admin account remains. <b>It cannot be undone.</b></p>
            <p className="muted small">The zip also holds <code>products-for-import.csv</code>. Use “Import CSV” on Categories &amp; products to add products to the new store. Product photos are not in the backup. Book store bills carry 0% GST; check this suits what you sell.</p>
            <label>Your password<input type="password" required autoComplete="current-password" value={v.password} onChange={set('password')} /></label>
            <label>Type CHANGE THEME<input required autoComplete="off" pattern="CHANGE THEME" title="CHANGE THEME in capital letters" value={v.confirm} onChange={set('confirm')} /></label>
            <button className="delete" disabled={busy}>Download backup and change theme</button>
          </form>
        </Modal>
      )}
    </section>
  );
}

/** Add products, with opening stock, from a CSV file. */
export function ImportProducts({ onDone }) {
  const { toast } = useApp();
  const [run, busy] = useAction();
  const file = useRef(null);
  const send = (f) => run(async () => {
    const body = new FormData();
    body.append('file', f);
    const r = await api.post('/import/products', body);
    toast(`Imported: ${r.added} new, ${r.updated} price updated, ${r.stocked} with stock`);
    onDone?.();
  });
  return (
    <>
      <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) send(f); }} />
      <button type="button" className="ghost" disabled={busy} title="Columns: category, name, size, price, quantity. Optional: hsn, barcode"
        onClick={() => file.current.click()}>Import CSV</button>
    </>
  );
}

/** Admin: save all data as a zip of CSV files, or put such a backup back. */
export function BackupSection() {
  const { toast } = useApp();
  const [run, busy] = useAction();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(null);
  const [v, setV] = useState({ password: '', confirm: '' });
  const pick = useRef(null);
  const restore = (e) => {
    e.preventDefault();
    run(async () => {
      const backup = await api.download('/admin/backup'); // today's data is saved first, in case this is the wrong file
      if (!backup) throw new Error('The backup of your current data could not be made, so nothing was changed');
      const body = new FormData();
      body.append('file', f); body.append('password', v.password); body.append('confirm', v.confirm); body.append('backup', backup);
      await api.post('/admin/restore-backup', body);
      toast('Backup restored');
      setTimeout(() => window.location.assign('/'), 1500);
    });
  };
  return (
    <section>
      <h2>Backup</h2>
      <p className="muted">A backup is one zip file with a CSV file for every table. It holds sign-in passwords in scrambled form, so keep it private. Product photos are not included.</p>
      <div className="bar">
        <button type="button" disabled={busy} onClick={() => run(() => api.download('/admin/backup'))}>Download backup (zip of CSV files)</button>
        <button type="button" className="ghost" onClick={() => setOpen(true)}>Import backup…</button>
      </div>
      {open && (
        <Modal title="Import backup" onClose={() => setOpen(false)}>
          <form className="form" onSubmit={restore}>
            <p>This <b>replaces all current data</b> with the data in the backup file. Your admin account stays as it is. Your current data is downloaded first, so you can go back.</p>
            <input ref={pick} type="file" accept=".zip,application/zip" hidden onChange={(e) => { setF(e.target.files[0] || null); e.target.value = ''; }} />
            <div className="logopick"><button type="button" className="ghost" onClick={() => pick.current.click()}>Choose backup file</button><span className="muted">{f ? f.name : 'No file chosen'}</span></div>
            <label>Your password<input type="password" required autoComplete="current-password" value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} /></label>
            <label>Type RESTORE<input required autoComplete="off" pattern="RESTORE" title="RESTORE in capital letters" value={v.confirm} onChange={(e) => setV({ ...v, confirm: e.target.value })} /></label>
            <button className="delete" disabled={busy || !f}>Download current data and import</button>
          </form>
        </Modal>
      )}
    </section>
  );
}
