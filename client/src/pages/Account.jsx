import { useState, useSyncExternalStore } from 'react';
import { api, session } from '../api';
import { canPrompt, isInstalled, onChange, promptInstall } from '../install';
import { Form, PIN_FIELD, PageHead, ROLE_NAMES, isBoss, useAction, useApp, useData } from '../ui';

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

function EmailSettings() {
  const { user, toast } = useApp();
  const status = useData(isBoss(user) ? '/email-status' : null);
  const [run, busy] = useAction();
  return (
    <section>
      <h2>Email alerts</h2>
      <p className="muted">Shop storage managers are emailed when the shop floor runs low; main storage managers when a shop storage runs low.</p>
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
    is('shopkeeper') && ['Make a bill', 'Open New bill, add items, enter discount and payment mode, then Generate bill. Print it or save it as PDF.'],
    is('shopkeeper') && ['Fix a wrong bill', 'Open the bill. On the same day use Cancel bill; later use Return items, which creates a credit note.'],
    is('shopkeeper') && ['Scan barcodes', 'On New bill, scan with a USB or Bluetooth scanner, or press Camera. Print labels under Categories & products.'],
    is('shopkeeper') && ['Reprint a bill', 'Open Bill / Invoice and search by bill number, customer name or phone.'],
    is('shopkeeper') && ['Ask for more stock', 'Open Stock management → Shop floor → Request next to the item.'],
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
