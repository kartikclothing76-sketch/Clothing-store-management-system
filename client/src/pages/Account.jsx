import { useState, useSyncExternalStore } from 'react';
import { api, session } from '../api';
import { canPrompt, isInstalled, onChange, promptInstall } from '../install';
import { BackupSection, ThemeSwitch } from '../theme';
import { Form, PIN_FIELD, PageHead, ROLE_NAMES, isBoss, useAction, useApp, useData, Modal } from '../ui';

export function SettingsPage() {
  const { user, toast } = useApp();
  return (
    <>
      <PageHead title="Settings" />
      <div className="two">
        <section>
          <h2>Your account</h2>
          <dl>
            <dt>Name</dt><dd>{user.name}</dd>
            <dt>Username</dt><dd>{user.username}</dd>
            <dt>Role</dt><dd>{ROLE_NAMES[user.role]}</dd>
            {user.shop_name && <><dt>Shop</dt><dd>{user.shop_name}</dd></>}
          </dl>
        </section>
        <EmailSettings />
        {user.role === 'admin' && <BackupSection />}
        {user.role === 'admin' && <ThemeSwitch />}
        {user.role === 'admin' && <KillSwitch />}
        {user.role !== 'admin' && <PinSettings />}
        <section>
          <h2>Change password</h2>
          <Form submit="Change password" fields={[
            { name: 'current', label: 'Current password', type: 'password', required: true, autoComplete: 'current-password' },
            { name: 'next', label: 'New password (8+ characters)', type: 'password', required: true, minLength: 8, autoComplete: 'new-password' },
          ]} onSubmit={async (v) => { session.token = (await api.post('/auth/password', v)).token; toast('Password changed'); }} />
        </section>
      </div>
    </>
  );
}

function PinSettings() {
  const { user, toast } = useApp();
  const [hasPin, setHasPin] = useState(user.has_pin);
  const [oldPin, setOldPin] = useState(null); // set once the server has confirmed it
  const save = async (v, extra) => {
    if (v.pin !== v.again) throw new Error('The two new PINs are not the same');
    await api.post('/auth/pin', { pin: v.pin, ...extra });
    user.has_pin = true; setHasPin(true); setOldPin(null);
    toast('PIN saved. You can now sign in with it.');
  };
  const newFields = [{ ...PIN_FIELD, name: 'pin', label: 'New PIN (6 digits)' }, { ...PIN_FIELD, name: 'again', label: 'New PIN again' }];
  return (
    <section>
      <h2>Login PIN</h2>
      {!hasPin ? (
        <>
          <p className="muted">Set a PIN to sign in without typing your password.</p>
          <Form key="first" submit="Set PIN"
            fields={[{ name: 'password', label: 'Your password', type: 'password', required: true, autoComplete: 'current-password' }, ...newFields]}
            onSubmit={async (v) => save(v, { password: v.password })} />
        </>
      ) : oldPin === null ? (
        <>
          <p className="muted">To change your PIN, first enter the current one.</p>
          <Form key="old" submit="Check old PIN" fields={[{ ...PIN_FIELD, name: 'old_pin', label: 'Old PIN' }]}
            onSubmit={async (v) => { await api.post('/auth/pin/check', v); setOldPin(v.old_pin); }} />
        </>
      ) : (
        <>
          <p className="muted">Old PIN is correct. Choose the new one.</p>
          <Form key="new" submit="Save new PIN" fields={newFields} onSubmit={async (v) => save(v, { old_pin: oldPin })} />
          <p><button type="button" className="ghost" onClick={() => setOldPin(null)}>Cancel</button></p>
        </>
      )}
    </section>
  );
}

function KillSwitch() {
  const { toast } = useApp();
  const [open, setOpen] = useState(false);
  const [run, busy] = useAction();
  return (
    <section className="killswitch">
      <h2>Kill switch: delete all data</h2>
      <p className="muted">Empties the whole database. Only your admin account remains.</p>
      <button type="button" className="delete" onClick={() => setOpen(true)}>Delete all data…</button>
      {open && (
        <Modal title="Delete all data" onClose={() => setOpen(false)}>
          <p>This permanently deletes <b>every shop, user, product, photo, stock record, bill, credit note, employee, salary record and log</b>. Only your admin account remains. <b>It cannot be undone.</b></p>
          <p className="muted small">GST rules normally require sales records to be kept for several years. Download them first.</p>
          <p><button type="button" className="ghost" disabled={busy} onClick={() => run(() => api.download('/admin/sales-backup'))}>Download sales backup (Excel)</button></p>
          <div className="destroy"><Form submit="Delete everything now"
            fields={[{ name: 'password', label: 'Your password', type: 'password', required: true, autoComplete: 'current-password' },
              { name: 'confirm', label: 'Type DELETE ALL', required: true, autoComplete: 'off', pattern: 'DELETE ALL', title: 'DELETE ALL in capital letters' }]}
            onSubmit={async (v) => {
              await api.post('/admin/factory-reset', v);
              setOpen(false);
              toast('All data has been deleted');
              setTimeout(() => window.location.assign('/'), 1500);
            }} /></div>
        </Modal>
      )}
    </section>
  );
}

function EmailSettings() {
  const { user, toast } = useApp();
  const status = useData(isBoss(user) ? '/email-status' : null);
  const [run, busy] = useAction();
  return (
    <section>
      <h2>Email alerts</h2>
      <p className="muted">Shop storage managers are emailed when the shop floor runs low; main storage managers when a shop storage runs low.</p>
      {isBoss(user) && <p className="muted">The data file of each month and year is emailed to every owner who has an email here (to the admin if no owner has one).</p>}
      <Form submit="Save email" initial={{ email: user.email }} fields={[{ name: 'email', label: 'Your email', type: 'email' }]}
        onSubmit={async (v) => { await api.put('/my-email', v); user.email = v.email.trim(); toast('Email saved'); }} />
      {status.data && (status.data.configured
        ? <button className="ghost" disabled={busy} onClick={() => run(() => api.post('/email-test'), 'Test email sent')}>Send me a test email</button>
        : <p className="error">Email sending is not set up on the server yet. See DEPLOY.md.</p>)}
    </section>
  );
}

function DownloadApp() {
  const ready = useSyncExternalStore(onChange, canPrompt);
  const [run] = useAction();
  return (
    <section className="download">
      <h2>Download the mobile app</h2>
      {isInstalled()
        ? <p className="muted">You are using the installed app.</p>
        : (
          <>
            <p className="muted">Open this page on your phone and add the app to your home screen. It needs an internet connection.</p>
            {ready && <p><button type="button" onClick={() => run(promptInstall)}>Download app</button></p>}
            <h3>Android (Chrome)</h3>
            <p className="muted">{ready ? 'Press Download app above.' : 'Tap the ⋮ menu, then Install app or Add to Home screen.'}</p>
            <h3>iPhone and iPad (Safari)</h3>
            <p className="muted">Tap the Share button, then Add to Home Screen, then Add.</p>
            <p><button type="button" className="ghost" onClick={() => run(() => navigator.clipboard.writeText(window.location.origin), 'App link copied')}>Copy app link</button></p>
          </>
        )}
    </section>
  );
}

export function Help() {
  const { user } = useApp();
  const boss = isBoss(user);
  const is = (...roles) => boss || roles.includes(user.role);
  const topics = [
    user.role === 'admin' && ['Set up a new shop', 'Open Users & shops → Shops → Add shop, then add its shop keeper and storage manager under Users.'],
    is('shopkeeper') && ['Make a bill', 'Open New bill, add items or combos, enter discount and payment mode, then Save bill. To print it later, press Open bill.'],
    boss && ['Make a combo', 'Open Categories & products → Combos → Add combo, choose the items and one price.'],
    is('shopkeeper') && ['Fix a wrong bill', 'Open the bill. On the same day use Cancel bill; later use Return items, which creates a credit note.'],
    is('shopkeeper') && ['Scan barcodes', 'On New bill, scan with a USB or Bluetooth scanner, or press Camera. Print labels under Categories & products.'],
    is('shopkeeper') && ['Reprint a bill', 'Open Bill / Invoice and search by bill number, customer name or phone.'],
    is('shopkeeper') && ['Ask for more stock', 'Open Stock management → Shop floor → Request next to the item.'],
    is('shopkeeper') && ['Count the cash', 'Open Cash counter. Add cash that is not from a sale, record expenses, and at day end use Take cash. What is left carries to the next day.'],
    is('shopkeeper') && ['Pay a small expense', 'On New bill press Misc expense, enter the amount and what it was for. It comes out of the cash counter.'],
    boss && ['Download your data', 'Every list has Export to Excel. Sales reports → Download all data gives a full month or year.'],
    user.storekeeper && ['Receive and send stock', 'Open Stock management → Shop storage. Add stock records a delivery; Send fills the shop floor.'],
    is('main_storage') && ['Receive and send stock', 'Open Stock management → Main storage. Add stock records a delivery; Send moves it to a shop storage.'],
    is('shop_storage') && ['Fill the shop floor', 'Open Stock requests and press Send, or go to Stock management → Shop storage → Send.'],
    is('shopkeeper') && ['Record leave and pay salary', 'Use Employees & leave to record leave, then Salary to review the month and Mark paid.'],
    ['Forgot a password', 'An admin or owner can set a new one under Users.'],
    user.role !== 'admin' && ['Sign in with a PIN', 'Set a 6-digit PIN under Settings, then choose PIN on the sign-in screen. If you forget it, ask the admin.'],
    ['Too many wrong tries', 'After 3 wrong passwords or PINs, sign-in is locked for 5 minutes.'],
  ].filter(Boolean);
  return (
    <>
      <PageHead title="Help & Support" />
      <DownloadApp />
      <div className="two">
        {topics.map(([title, body]) => <section key={title}><h2>{title}</h2><p className="muted">{body}</p></section>)}
      </div>
    </>
  );
}
