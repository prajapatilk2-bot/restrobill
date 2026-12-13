import React, { useState, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { menu as menuApi } from '../../lib/api';
import { Button, Modal, Badge, VegDot, Empty } from '../../components';
import { rupeesDisplay } from '../../lib/api';
import type { MenuItem } from '@restrobill/shared';

export default function MenuPage() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);

  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: menuApi.listCategories });
  const { data: items = [], isLoading } = useQuery({
    queryKey: ['menu-items', showArchived],
    queryFn: () => menuApi.listItems(showArchived),
  });

  const archive = useMutation({
    mutationFn: (id: string) => menuApi.archiveItem(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['menu-items'] }); toast.success('Item archived'); },
  });

  const toggleAvailable = useMutation({
    mutationFn: ({ id, v }: { id: string; v: boolean }) => menuApi.updateItem(id, { isAvailable: v }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['menu-items'] }),
  });

  const importCsv = async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    const token = localStorage.getItem('token');
    const res = await fetch('/api/menu/import-csv', {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: fd,
    });
    const data = await res.json() as { imported: number; errors: string[] };
    toast.success(`Imported ${data.imported} items`);
    if (data.errors.length) toast.error(`${data.errors.length} errors – check console`);
    console.log('CSV import errors:', data.errors);
    qc.invalidateQueries({ queryKey: ['menu-items'] });
    qc.invalidateQueries({ queryKey: ['categories'] });
  };

  const grouped = categories.map((cat) => ({
    cat,
    items: items.filter((i) => i.categoryId === cat.id),
  }));

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h1 className="text-2xl font-bold text-gray-900">Menu ({items.length} items)</h1>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1 text-sm text-gray-600 cursor-pointer">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            Show archived
          </label>
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) importCsv(f); }} />
          <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>Import CSV</Button>
          <Button size="sm" onClick={() => setCreating(true)}>+ Add Item</Button>
        </div>
      </div>

      {/* CSV format hint */}
      <details className="text-xs text-gray-500 bg-gray-50 rounded-lg p-3">
        <summary className="cursor-pointer font-medium">CSV format</summary>
        <code className="block mt-2">category,name,price_rupees,is_veg,cgst_rate,sgst_rate,description<br/>
        Starters,Paneer Tikka,180,1,2.5,2.5,Grilled cottage cheese</code>
      </details>

      {grouped.map(({ cat, items: catItems }) =>
        catItems.length === 0 ? null : (
          <div key={cat.id} className="bg-white rounded-xl border overflow-hidden">
            <div className="bg-gray-50 px-4 py-2 flex items-center justify-between">
              <h2 className="font-semibold text-gray-800">{cat.name}</h2>
              <span className="text-xs text-gray-500">{catItems.length} items</span>
            </div>
            <div className="divide-y">
              {catItems.map((item) => (
                <div key={item.id} className={`flex items-center gap-3 px-4 py-3 ${item.archivedAt ? 'opacity-50' : ''}`}>
                  <VegDot isVeg={item.isVeg} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm">{item.name}</span>
                      {!item.isAvailable && <Badge variant="yellow">Unavailable</Badge>}
                      {item.archivedAt && <Badge variant="gray">Archived</Badge>}
                    </div>
                    <div className="text-xs text-gray-500">{rupeesDisplay(item.basePrice)}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    {!item.archivedAt && (
                      <button
                        onClick={() => toggleAvailable.mutate({ id: item.id, v: !item.isAvailable })}
                        className={`text-xs px-2 py-1 rounded ${item.isAvailable ? 'bg-green-100 text-green-700' : 'bg-yellow-100 text-yellow-700'}`}
                      >
                        {item.isAvailable ? 'Available' : 'Unavailable'}
                      </button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => setEditingItem(item)}>Edit</Button>
                    {!item.archivedAt && (
                      <Button variant="ghost" size="sm" onClick={() => archive.mutate(item.id)}>Archive</Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ),
      )}

      {items.length === 0 && <Empty message="No menu items yet. Import CSV or add manually." />}

      <ItemFormModal
        open={creating || !!editingItem}
        item={editingItem}
        categories={categories}
        onClose={() => { setCreating(false); setEditingItem(null); }}
        onSaved={() => { qc.invalidateQueries({ queryKey: ['menu-items'] }); qc.invalidateQueries({ queryKey: ['categories'] }); }}
      />
    </div>
  );
}

function ItemFormModal({ open, item, categories, onClose, onSaved }: {
  open: boolean;
  item: MenuItem | null;
  categories: { id: string; name: string }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    categoryId: item?.categoryId ?? categories[0]?.id ?? '',
    name: item?.name ?? '',
    description: item?.description ?? '',
    basePriceRupees: item ? (item.basePrice / 100).toFixed(2) : '',
    isVeg: item?.isVeg ?? true,
    cgstRate: item?.cgstRate ?? 250,
    sgstRate: item?.sgstRate ?? 250,
  });

  const save = useMutation({
    mutationFn: () => {
      const data = {
        categoryId: form.categoryId, name: form.name,
        description: form.description || undefined,
        basePrice: Math.round(parseFloat(form.basePriceRupees) * 100),
        isVeg: form.isVeg, cgstRate: form.cgstRate, sgstRate: form.sgstRate,
      };
      return item ? menuApi.updateItem(item.id, data) : menuApi.createItem(data);
    },
    onSuccess: () => { onSaved(); onClose(); toast.success(item ? 'Item updated' : 'Item created'); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!open) return null;

  return (
    <Modal open={open} onClose={onClose} title={item ? 'Edit Item' : 'Add Menu Item'}>
      <div className="space-y-3">
        <div>
          <label className="text-sm font-medium text-gray-700">Category</label>
          <select className="mt-1 w-full border rounded-lg px-3 py-2 text-sm"
            value={form.categoryId} onChange={(e) => setForm((f) => ({ ...f, categoryId: e.target.value }))}>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div>
          <label className="text-sm font-medium text-gray-700">Name</label>
          <input className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
        </div>
        <div>
          <label className="text-sm font-medium text-gray-700">Price (₹)</label>
          <input type="number" step="0.50" className="mt-1 w-full border rounded-lg px-3 py-2 text-sm"
            value={form.basePriceRupees} onChange={(e) => setForm((f) => ({ ...f, basePriceRupees: e.target.value }))} />
        </div>
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={form.isVeg} onChange={(e) => setForm((f) => ({ ...f, isVeg: e.target.checked }))} />
            Veg
          </label>
        </div>
        <Button className="w-full" onClick={() => save.mutate()} loading={save.isPending}>
          {item ? 'Save Changes' : 'Add Item'}
        </Button>
      </div>
    </Modal>
  );
}
