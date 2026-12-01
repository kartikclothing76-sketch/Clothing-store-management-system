import { useState } from 'react';
import { api } from '../api';
import { AdminTabs, PIN_FIELD, PageHead, Form, Modal, ROLE_NAMES, Table, dateTime, useAction, useApp, useData } from '../ui';
import { ExportButton } from '../download';

export function Shops() {
  const { user, shops, reloadShops, toast } = useApp();
  const [modal, setModal] = useState(null);
  const [run] = useAction();
  const done = (message) => { setModal(null); reloadShops(); toast(message); };
  return (
    <>
      <PageHead title="Shops" />
      <AdminTabs />
      <div className="bar">{user.role === 'admin' && <button onClick={() => setModal({})}>Add shop</button>}<ExportButton url="/export/shops" /></div>
      <Table rows={shops} empty="No shops yet. Add your first shop." columns={[
        ['Name', 'name'], ['Address', 'address'], ['Phone', 'phone'], ['GSTIN', 'gstin'],
        ['', (s) => (
          <div className="actions">
            <button className="ghost" onClick={() => setModal(s)}>Edit</button>
            <button className="ghost" onClick={() => window.confirm(`Remove ${s.name}? Its users will be signed out. Bills are kept.`)
              && run(async () => { await api.del(`/shops/${s.id}`); done('Shop removed'); })}>Remove</button>
          </div>
        )],
      ]} />
      {modal && (
        <Modal title={modal.id ? 'Edit shop' : 'Add shop'} onClose={() => setModal(null)}>
          <Form initial={modal} fields={[{ name: 'name', label: 'Shop name', required: true }, { name: 'address', label: 'Address' },
            { name: 'phone', label: 'Phone' }, { name: 'gstin', label: 'GSTIN', maxLength: 15 }]}
            onSubmit={async (v) => { await (modal.id ? api.put(`/shops/${modal.id}`, v) : api.post('/shops', v)); done('Shop saved'); }} />
        </Modal>
      )}
    </>
  );
}

const isLocked = (u) => u.lock_at && new Date(u.lock_at) <= new Date();
function Access({ user }) {
  if (!user.lock_at) return <span className="pill green">Active</span>;
  if (isLocked(user)) return <span className="pill red">Locked</span>;
  return <span>Locks on {dateTime(user.lock_at)}</span>;
}

/** Date and time are entered and shown in India time. */
function LockModal({ target, onClose, onDone }) {
  const [run, busy] = useAction();
  const save = async (lockAt, message) => { await api.put(`/users/${target.id}/lock`, { lock_at: lockAt }); onDone(message); };
  const current = target.lock_at ? new Date(target.lock_at).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 16).replace(' ', 'T') : '';
  return (
    <Modal title={`Lock / Unlock ${target.name}`} onClose={onClose}>
      <p className="muted">At the chosen time the user is signed out and cannot sign in. For 30 days before it, they see a payment reminder each time they sign in.</p>
      <Form submit="Set lock date" initial={{ at: current }} fields={[{ name: 'at', label: 'Lock from (India time)', type: 'datetime-local', required: true }]}
        onSubmit={(v) => save(`${v.at.slice(0, 16)}:00+05:30`, 'Lock date saved')} />
      <div className="bar">
        <button type="button" className="ghost danger" disabled={busy || isLocked(target)} onClick={() => run(() => save(new Date().toISOString(), `${target.name} is locked`))}>Lock now</button>
        <button type="button" className="ghost" disabled={busy || !target.lock_at} onClick={() => run(() => save(null, `${target.name} is unlocked`))}>Unlock</button>
      </div>
    </Modal>
  );
}

function PinModal({ target, onClose, onDone }) {
  const [run, busy] = useAction();
  const save = async (pin, message) => { await api.put(`/users/${target.id}/pin`, { pin }); onDone(message); };
  return (
    <Modal title={`PIN for ${target.name}`} onClose={onClose}>
      <Form submit="Save PIN" fields={[{ ...PIN_FIELD, name: 'pin', label: 'New PIN (6 digits)' }]} onSubmit={(v) => save(v.pin, 'PIN saved')} />
      {target.has_pin && <p><button type="button" className="ghost danger" disabled={busy} onClick={() => run(() => save(null, 'PIN removed'))}>Remove PIN</button></p>}
    </Modal>
  );
}

export function Users() {
  const { user, shops, toast } = useApp();
  const list = useData('/users');
  const [modal, setModal] = useState(null);
  const [locking, setLocking] = useState(null);
  const [pinFor, setPinFor] = useState(null);
  const [run] = useAction();
  const done = (message) => { setModal(null); setLocking(null); setPinFor(null); list.reload(); toast(message); };
  const roles = Object.entries(ROLE_NAMES).filter(([r]) => r !== 'admin'); // the one admin is created by the server
  const needsShop = (v) => v.role === 'shopkeeper' || v.role === 'shop_storage';
  return (
    <>
      <PageHead title="Users" />
      <AdminTabs />
      {user.role === 'admin'
        ? <div className="bar"><button onClick={() => setModal({})}>Add user</button></div>
        : <p className="muted">You can change a user’s password and email. An admin manages everything else.</p>}
      <div className="bar"><ExportButton url="/export/users" /></div>
      <Table rows={list.data} error={list.error} columns={[
        ['Name', 'name'], ['Username', 'username'], ['Email', 'email'], ['Role', (u) => ROLE_NAMES[u.role]], ['Shop', 'shop_name'],
        ...(user.role === 'admin' ? [['Access', (u) => <Access user={u} />]] : []),
        ['', (u) => (
          <div className="actions">
            <button className="ghost" onClick={() => setModal(u)}>Edit</button>
            {user.role === 'admin' && u.role !== 'admin' && <button className="ghost" onClick={() => setLocking(u)}>Lock / Unlock</button>}
            {user.role === 'admin' && u.role !== 'admin' && <button className="ghost" onClick={() => setPinFor(u)}>{u.has_pin ? 'Change PIN' : 'Set PIN'}</button>}
            {user.role === 'admin' && u.id !== user.id && <button className="ghost" onClick={() => window.confirm(`Remove ${u.name}?`)
              && run(async () => { await api.del(`/users/${u.id}`); done('User removed'); })}>Remove</button>}
          </div>
        )],
      ]} />
      {pinFor && <PinModal target={pinFor} onClose={() => setPinFor(null)} onDone={done} />}
      {locking && <LockModal target={locking} onClose={() => setLocking(null)} onDone={done} />}
      {modal && (
        <Modal title={modal.id ? `Edit ${modal.name}` : 'Add user'} onClose={() => setModal(null)}>
          <Form initial={modal} fields={user.role !== 'admin' ? [
            { name: 'password', label: 'New password (leave blank to keep)', type: 'password', minLength: 8, autoComplete: 'new-password' },
            { name: 'email', label: 'Email', type: 'email' },
          ] : [
            { name: 'name', label: 'Full name', required: true },
            { name: 'username', label: 'Username', required: true, autoComplete: 'off' },
            { name: 'password', label: modal.id ? 'New password (leave blank to keep)' : 'Password (8+ characters)', type: 'password', required: !modal.id, minLength: 8, autoComplete: 'new-password' },
            { name: 'email', label: 'Email (for low stock alerts)', type: 'email' },
            { name: 'role', label: 'Role', required: true, options: roles, show: () => modal.role !== 'admin' },
            { name: 'shop_id', label: 'Shop', required: true, options: shops.map((s) => [s.id, s.name]), show: needsShop },
          ]} onSubmit={async (v) => { await (modal.id ? api.put(`/users/${modal.id}`, v) : api.post('/users', v)); done('User saved'); }} />
        </Modal>
      )}
    </>
  );
}

export function Logs() {
  const logs = useData('/logs');
  return (
    <>
      <PageHead title="System logs" />
      <AdminTabs />
      <p className="muted">Latest 500 entries. The Excel file holds up to 50,000.</p>
      <div className="bar"><ExportButton url="/export/logs" /></div>
      <Table rows={logs.data} error={logs.error} columns={[
        ['Time', (l) => dateTime(l.created_at)], ['User', (l) => l.user_name || '—'], ['Action', 'action'], ['Detail', 'detail'], ['IP', 'ip'],
      ]} />
    </>
  );
}
