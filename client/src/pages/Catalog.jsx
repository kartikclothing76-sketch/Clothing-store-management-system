import { useBrand } from '../brand';
import { ImportProducts } from '../theme';
import { useState } from 'react';
import { api } from '../api';
import { CameraScanner, Labels } from '../barcode';
import { ProductImage, shrinkPhoto } from '../product';
import { PageHead, Form, Modal, Table, isBoss, rupees, useAction, useApp, useData } from '../ui';
import { ExportButton } from '../download';
import Combos from '../combos';

export default function Catalog() {
  const brand = useBrand();
  const { user, toast } = useApp();
  const categories = useData('/categories');
  const products = useData('/products');
  const [modal, setModal] = useState(null);
  const [code, setCode] = useState('');
  const [run] = useAction();
  const boss = isBoss(user);
  const canCategory = boss || user.role === 'shopkeeper';
  const canProduct = boss || user.role === 'main_storage' || Boolean(user.storekeeper);
  const done = (message) => { setModal(null); categories.reload(); products.reload(); toast(message); };
  const remove = (url, name) => window.confirm(`Remove ${name}?`) && run(async () => { await api.del(url); done('Removed'); });

  return (
    <>
      <PageHead title="Categories & products" />
      <section>
        <div className="bar"><h2>Categories</h2><ExportButton url="/export/products" />{canCategory && <button onClick={() => setModal({ type: 'category' })}>Add category</button>}</div>
        <Table rows={categories.data} error={categories.error} columns={[
          ['Name', 'name'], ['HSN code', 'hsn'],
          ['', (c) => canCategory && <button className="ghost" onClick={() => remove(`/categories/${c.id}`, `${c.name} and its products`)}>Remove</button>],
        ]} />
      </section>
      <Combos key={products.data?.length} products={products.data || []} />
      <section>
        <div className="bar"><h2>Products</h2><button className="ghost" disabled={!products.data?.length} onClick={() => setModal({ type: 'labels', products: products.data })}>Print all labels</button>
          {canProduct && <ImportProducts onDone={() => products.reload()} />}
          {canProduct && <button onClick={() => { setCode(''); setModal({ type: 'product' }); }}>Add product</button>}</div>
        <Table rows={products.data} error={products.error} columns={[
          ['Photo', (p) => <span className="thumb"><ProductImage product={p} size={20} /></span>],
          ['Category', 'category'], ['Name', 'name'], [brand.size, 'size'], ['Price (incl. GST)', (p) => rupees(p.price)],
          ['Barcode', (p) => <code>{p.barcode}</code>],
          ['', (p) => (
            <div className="actions">
              {canProduct && (
                <label className="button ghost upload">{p.photo ? 'Change photo' : 'Add photo'}
                  <input type="file" accept="image/*" onChange={(e) => {
                    const file = e.target.files[0];
                    e.target.value = '';
                    if (file) run(async () => { await api.put(`/products/${p.id}/photo`, { photo: await shrinkPhoto(file) }); done('Photo saved'); });
                  }} />
                </label>
              )}
              {canProduct && p.photo && <button className="ghost" onClick={() => run(async () => { await api.put(`/products/${p.id}/photo`, { photo: null }); done('Photo removed'); })}>Remove photo</button>}
              <button className="ghost" onClick={() => setModal({ type: 'labels', products: [p] })}>Label</button>
              {canProduct && <button className="ghost" onClick={() => setModal({ type: 'barcode', product: p })}>Edit barcode</button>}
              {boss && <button className="ghost" onClick={() => setModal({ type: 'price', product: p })}>Change price</button>}
              {boss && <button className="ghost" onClick={() => remove(`/products/${p.id}`, `${p.name} ${p.size}`)}>Remove</button>}
            </div>
          )],
        ]} />
      </section>
      {modal?.type === 'category' && (
        <Modal title="Add category" onClose={() => setModal(null)}>
          <Form fields={[{ name: 'name', label: 'Category name', required: true }, { name: 'hsn', label: 'HSN code (printed on bills)' }]}
            onSubmit={async (v) => { await api.post('/categories', v); done('Category added'); }} />
        </Modal>
      )}
      {modal?.type === 'product' && (
        <Modal title="Add product" onClose={() => setModal(null)}>
          <button type="button" className="ghost" onClick={() => setCode((c) => (c === 'camera' ? '' : 'camera'))}>Scan the maker’s barcode with camera</button>
          {code === 'camera' && <CameraScanner onCode={setCode} onClose={() => setCode('')} />}
          <Form key={code === 'camera' ? '' : code} initial={{ barcode: code === 'camera' ? '' : code, ...modal.values }} fields={[
            { name: 'category_id', label: 'Category', required: true, options: (categories.data || []).map((c) => [c.id, c.name]) },
            { name: 'name', label: 'Product name', required: true }, { name: 'size', label: brand.size },
            { name: 'price', label: 'Selling price incl. GST (₹)', type: 'number', min: 1, step: '0.01', required: true },
            { name: 'barcode', label: 'Barcode (scan it, or leave blank to create one)', maxLength: 32 },
          ]} onSubmit={async (v) => { await api.post('/products', v); done('Product added'); }} />
        </Modal>
      )}
      {modal?.type === 'labels' && <Labels products={modal.products} onClose={() => setModal(null)} />}
      {modal?.type === 'barcode' && (
        <Modal title={`Barcode of ${modal.product.name} ${modal.product.size}`} onClose={() => setModal(null)}>
          <Form initial={modal.product} fields={[{ name: 'barcode', label: 'Scan or type (blank creates an in-store code)', maxLength: 32, autoFocus: true }]}
            onSubmit={async (v) => { await api.put(`/products/${modal.product.id}/barcode`, v); done('Barcode saved'); }} />
        </Modal>
      )}
      {modal?.type === 'price' && (
        <Modal title={`Price of ${modal.product.name} ${modal.product.size}`} onClose={() => setModal(null)}>
          <Form initial={modal.product} fields={[{ name: 'price', label: 'Price incl. GST (₹)', type: 'number', min: 1, step: '0.01', required: true }]}
            onSubmit={async (v) => { await api.put(`/products/${modal.product.id}`, v); done('Price updated'); }} />
        </Modal>
      )}
    </>
  );
}
