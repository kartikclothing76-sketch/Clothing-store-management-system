import { useState } from 'react';
import { api } from '../api';
import { AdminTabs, PageHead, Form, Modal, ROLE_NAMES, Table, dateTime, useAction, useApp, useData } from '../ui';

export function Shops() {
  const { shops, reloadShops, toast } = useApp();
  const [modal, setModal] = useState(null);
  const [run] = useAction();
  const done = (message) => { setModal(null); reloadShops(); toast(message); };
  return (
    <>
      <PageHead title="Shops" />
      <AdminTabs />
      <div className="bar"><button onClick={() => setModal({})}>Add shop</button></div>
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

export function Users() {
  const { user, shops, toast } = useApp();
  const list = useData('/users');
  const [modal, setModal] = useState(null);
  const [run] = useAction();
  const done = (message) => { setModal(null); list.reload(); toast(message); };
  const roles = Object.entries(ROLE_NAMES).filter(([r]) => r !== 'admin' || user.role === 'admin');
  const needsShop = (v) => v.role === 'shopkeeper' || v.role === 'shop_storage';
  return (
    <>
      <PageHead title="Users" />
      <AdminTabs />
      <div className="bar"><button onClick={() => setModal({})}>Add user</button></div>
      <Table rows={list.data} error={list.error} columns={[
        ['Name', 'name'], ['Username', 'username'], ['Email', 'email'], ['Role', (u) => ROLE_NAMES[u.role]], ['Shop', 'shop_name'],
        ['', (u) => (
          <div className="actions">
            <button className="ghost" onClick={() => setModal(u)}>Edit</button>
            {u.id !== user.id && <button className="ghost" onClick={() => window.confirm(`Remove ${u.name}?`)
              && run(async () => { await api.del(`/users/${u.id}`); done('User removed'); })}>Remove</button>}
          </div>
        )],
      ]} />
      {modal && (
        <Modal title={modal.id ? 'Edit user' : 'Add user'} onClose={() => setModal(null)}>
          <Form initial={modal} fields={[
            { name: 'name', label: 'Full name', required: true },
            { name: 'username', label: 'Username', required: true, autoComplete: 'off' },
            { name: 'password', label: modal.id ? 'New password (leave blank to keep)' : 'Password (8+ characters)', type: 'password', required: !modal.id, minLength: 8, autoComplete: 'new-password' },
            { name: 'email', label: 'Email (for low stock alerts)', type: 'email' },
            { name: 'role', label: 'Role', required: true, options: roles },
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
      <p className="muted">Latest 500 entries.</p>
      <Table rows={logs.data} error={logs.error} columns={[
        ['Time', (l) => dateTime(l.created_at)], ['User', (l) => l.user_name || '—'], ['Action', 'action'], ['Detail', 'detail'], ['IP', 'ip'],
      ]} />
    </>
  );
}
