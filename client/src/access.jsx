// Signing out on time, the payment reminder and the locked screen.
import { useEffect } from 'react';
import { api } from './api';
import { dateTime, Logo } from './ui';
import { signOut } from './Layout';

const REMIND_SECONDS = 30 * 24 * 60 * 60; // remind for one month before the lock
export const reminderDue = (user) => user.role !== 'admin' && user.lock_in != null && user.lock_in <= REMIND_SECONDS;

/** Sign out after 8 hours, and notice a lock as soon as its time arrives. */
export function useSessionWatch(user) {
  useEffect(() => {
    if (!user) return undefined;
    const ends = Date.now() + user.expires_in * 1000;
    let timer;
    const wait = (lockIn) => {
      clearTimeout(timer);
      const seconds = Math.min(60, lockIn == null ? 60 : lockIn + 1, (ends - Date.now()) / 1000);
      timer = setTimeout(check, Math.max(1, seconds) * 1000);
    };
    async function check() {
      if (Date.now() >= ends) return signOut();
      // The server answers 423 once the account is locked; api.js then shows the locked screen.
      try { wait((await api.get('/auth/me')).lock_in); } catch { wait(null); }
    }
    // Phones pause timers in the background, so check again on return.
    const back = () => document.visibilityState === 'visible' && check();
    document.addEventListener('visibilitychange', back);
    wait(user.lock_in);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', back); };
  }, [user]);
}

function Notice({ title, children }) {
  return (
    <div className="notice">
      <div role="alertdialog" aria-label={title}>
        <Logo />
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

export function PaymentReminder({ user, onContinue }) {
  return (
    <Notice title="Payment due">
      <p>Please make the payment for services. Otherwise your access will be locked on <b>{dateTime(user.lock_at)}</b>.</p>
      <button type="button" onClick={onContinue}>Continue</button>
      <button type="button" className="ghost" onClick={signOut}>Sign out</button>
    </Notice>
  );
}

export function Locked() {
  return (
    <Notice title="Access locked">
      <p>Your access is locked. Please make the payment for services to use the app again.</p>
      <button type="button" onClick={() => { sessionStorage.removeItem('locked'); window.location.assign('/'); }}>Back to sign in</button>
    </Notice>
  );
}
