import React, { useState, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { menu as menuApi } from '../../lib/api';
import { Button, Modal, Badge, VegDot, Empty } from '../../components';
import { rupeesDisplay } from '../../lib/api';
import type { MenuItem } from '@restrobill/shared';

const SAMPLE_CSV =
  `category,name,price_rupees,is_veg,cgst_rate,sgst_rate,description\r\n` +
  `Starters,Paneer Tikka,180,1,2.5,2.5,Grilled cottage cheese with spices\r\n` +
  `Starters,Chicken 65,160,0,2.5,2.5,Spicy fried chicken\r\n` +
  `Main Course,Dal Makhani,160,1,2.5,2.5,Creamy black lentils\r\n` +
  `Main Course,Butter Chicken,240,0,2.5,2.5,Classic tomato gravy\r\n` +
  `Beverages,Lassi,60,1,2.5,2.5,\r\n`;

type CsvPreviewRow = {
  row: number;
  category: string;
  name: string;
  price_rupees: string;
  is_veg: string;
  cgst_rate: string;
  sgst_rate: string;
  description: string;
  error?: string;
};

function parseCsvPreview(text: string): CsvPreviewRow[] {
  const lines = text.trim().split(/\r?\n/);
  if (!lines.length) return [];
  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const required = ['category', 'name', 'price_rupees'];
  return lines.slice(1).map((line, i) => {
    const vals = line.split(',').map((v) => v.trim());
    const obj: Record<string, string> = {};
    headers.forEach((h, j) => { obj[h] = vals[j] ?? ''; });
    const errors: string[] = [];
    required.forEach((f) => { if (!obj[f]) errors.push(`missing ${f}`); });
    if (obj['price_rupees'] && isNaN(parseFloat(obj['price_rupees']))) errors.push('invalid price');
    return {
      row: i + 2,
      category: obj['category'] ?? '',
      name: obj['name'] ?? '',
      price_rupees: obj['price_rupees'] ?? '',
      is_veg: obj['is_veg'] ?? '1',
      cgst_rate: obj['cgst_rate'] ?? '2.5',
      sgst_rate: obj['sgst_rate'] ?? '2.5',
      description: obj['description'] ?? '',
      error: errors.length ? errors.join('; ') : undefined,
    };
  }).filter((r) => r.name || r.category);
}

export default function MenuPage() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
  const [csvPreview, setCsvPreview] = useState<CsvPreviewRow[] | null>(null);
  const [csvText, setCsvText] = useState('');
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const [newCategory, setNewCategory] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [formKey, setFormKey] = useState(0);

  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: menuApi.listCategories });
  const { data: items = [], isLoading } = useQuery({
    queryKey: ['menu-items', showArchived],
    queryFn: () => menuApi.listItems(showArchived),
  });

  const archive = useMutation({
    mutationFn: (id: string) => menuApi.archiveItem(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['menu-items'] }); toast.success('Item archived'); },
  });

  const addCategory = useMutation({
    mutationFn: () => menuApi.createCategory(newCategory.trim()),
    onSuccess: () => {
      toast.success('Category added');
      setNewCategory('');
      qc.invalidateQueries({ queryKey: ['categories'] });
    },
    onError: (e: Error) => toast.error(e.message || 'Could not add the category'),
  });

  const renameCategory = useMutation({
    mutationFn: () => menuApi.renameCategory(renamingId!, renameValue.trim()),
    onSuccess: () => {
      toast.success('Category renamed');
      setRenamingId(null);
      qc.invalidateQueries({ queryKey: ['categories'] });
    },
    onError: (e: Error) => toast.error(e.message || 'Could not rename the category'),
  });

  const toggleAvailable = useMutation({
    mutationFn: ({ id, v }: { id: string; v: boolean }) => menuApi.updateItem(id, { isAvailable: v }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['menu-items'] }),
  });

  const handleFileSelect = (file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      setCsvText(text);
      setCsvPreview(parseCsvPreview(text));
      setImportErrors([]);
    };
    reader.readAsText(file);
    if (fileRef.current) fileRef.current.value = '';
  };

  const confirmImport = async () => {
    setImporting(true);
    try {
      const fd = new FormData();
      fd.append('file', new Blob([csvText], { type: 'text/csv' }), 'import.csv');
      const token = localStorage.getItem('token');
      const res = await fetch('/api/menu/import-csv', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: fd,
      });
      const data = await res.json() as { imported?: number; errors?: string[]; message?: string | string[] };
      if (!res.ok) {
        const msg = Array.isArray(data.message) ? data.message.join(', ') : data.message;
        setImportErrors([msg || `Import failed (error ${res.status})`]);
        return;
      }
      const imported = data.imported ?? 0;
      const errors = data.errors ?? [];
      if (errors.length) {
        setImportErrors(errors);
      } else {
        toast.success(`Imported ${imported} items`);
        setCsvPreview(null);
        setCsvText('');
      }
      if (imported > 0) {
        qc.invalidateQueries({ queryKey: ['menu-items'] });
        qc.invalidateQueries({ queryKey: ['categories'] });
      }
    } catch {
      toast.error('Import failed');
    } finally {
      setImporting(false);
    }
  };

  const downloadSample = () => {
    const blob = new Blob([SAMPLE_CSV], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'menu-sample.csv';
    a.click();
    URL.revokeObjectURL(a.href);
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
            onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFileSelect(f); }} />
          <Button variant="secondary" size="sm" onClick={downloadSample}>↓ Sample CSV</Button>
          <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>Import CSV</Button>
          <Button size="sm" onClick={() => { setFormKey((k) => k + 1); setCreating(true); }}>+ Add Item</Button>
        </div>
      </div>

      {/* CSV format hint */}
      <details className="text-xs text-gray-500 bg-gray-50 rounded-lg p-3">
        <summary className="cursor-pointer font-medium">CSV format</summary>
        <code className="block mt-2 whitespace-pre">category,name,price_rupees,is_veg,cgst_rate,sgst_rate,description
Starters,Paneer Tikka,180,1,2.5,2.5,Grilled cottage cheese</code>
        <p className="mt-1">is_veg: 1=Veg, 0=Non-Veg. cgst_rate/sgst_rate in % (e.g. 2.5). Click "↓ Sample CSV" to get a template.</p>
      </details>

      {/* Categories: create and rename (also shows empty categories) */}
      <div className="bg-white rounded-xl border p-4 space-y-3" data-testid="categories-card">
        <h2 className="font-semibold text-gray-800">Categories</h2>
        <div className="flex gap-2">
          <input
            className="flex-1 border rounded-lg px-3 py-2 text-sm"
            placeholder="New category name, e.g. Starters"
            aria-label="New category name"
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && newCategory.trim()) addCategory.mutate(); }}
          />
          <Button size="sm" disabled={!newCategory.trim()} loading={addCategory.isPending} onClick={() => addCategory.mutate()}>
            Add category
          </Button>
        </div>
        {categories.length === 0 ? (
          <p className="text-sm text-amber-700 bg-amber-50 rounded p-2">
            No categories yet. Add one above (or import a CSV), then use “+ Add Item”.
          </p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {categories.map((c) => (
              <li key={c.id} className="flex items-center gap-1 bg-gray-50 border rounded-full pl-3 pr-1 py-1 text-sm">
                {renamingId === c.id ? (
                  <>
                    <input
                      autoFocus
                      className="border rounded px-2 py-0.5 text-sm w-36"
                      aria-label={`New name for ${c.name}`}
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter' && renameValue.trim()) renameCategory.mutate(); if (e.key === 'Escape') setRenamingId(null); }}
                    />
                    <Button size="sm" disabled={!renameValue.trim()} loading={renameCategory.isPending} onClick={() => renameCategory.mutate()}>Save</Button>
                    <Button size="sm" variant="ghost" onClick={() => setRenamingId(null)}>Cancel</Button>
                  </>
                ) : (
                  <>
                    <span>{c.name}</span>
                    <button
                      className="text-xs text-brand-600 hover:underline px-2"
                      aria-label={`Rename category ${c.name}`}
                      onClick={() => { setRenamingId(c.id); setRenameValue(c.name); }}
                    >
                      Rename
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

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
                    <Button variant="ghost" size="sm" onClick={() => { setFormKey((k) => k + 1); setEditingItem(item); }}>Edit</Button>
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

      {items.length === 0 && <Empty message="No menu items yet. Add a category, then “+ Add Item” — or Import CSV." />}

      {/* CSV Import Preview Modal */}
      <Modal
        open={!!csvPreview}
        title={`CSV Preview (${csvPreview?.length ?? 0} rows)`}
        onClose={() => { setCsvPreview(null); setCsvText(''); setImportErrors([]); }}
      >
        <div className="space-y-3 max-h-[60vh] overflow-y-auto">
          {importErrors.length > 0 && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 space-y-1">
              <p className="text-sm font-semibold text-red-700">Import errors:</p>
              {importErrors.map((e, i) => <p key={i} className="text-xs text-red-600">{e}</p>)}
            </div>
          )}
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="bg-gray-50 text-gray-500">
                <th className="px-2 py-1 border">Row</th>
                <th className="px-2 py-1 border">Category</th>
                <th className="px-2 py-1 border">Name</th>
                <th className="px-2 py-1 border">Price ₹</th>
                <th className="px-2 py-1 border">Veg</th>
                <th className="px-2 py-1 border">Error</th>
              </tr>
            </thead>
            <tbody>
              {csvPreview?.map((r) => (
                <tr key={r.row} className={r.error ? 'bg-red-50' : 'bg-white'}>
                  <td className="px-2 py-1 border text-gray-400">{r.row}</td>
                  <td className="px-2 py-1 border">{r.category}</td>
                  <td className="px-2 py-1 border font-medium">{r.name}</td>
                  <td className="px-2 py-1 border">{r.price_rupees}</td>
                  <td className="px-2 py-1 border">{r.is_veg === '0' ? 'Non-Veg' : 'Veg'}</td>
                  <td className="px-2 py-1 border text-red-600">{r.error ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {csvPreview?.some((r) => r.error) && (
            <p className="text-xs text-amber-700 bg-amber-50 p-2 rounded">
              Rows with errors will be skipped. Valid rows will be imported.
            </p>
          )}
          <div className="flex gap-2 justify-end pt-2 border-t">
            <Button variant="secondary" onClick={() => { setCsvPreview(null); setCsvText(''); setImportErrors([]); }}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={confirmImport}
              disabled={importing || (csvPreview?.length ?? 0) === 0}
            >
              {importing ? 'Importing…' : `Import ${csvPreview?.filter((r) => !r.error).length ?? 0} valid rows`}
            </Button>
          </div>
        </div>
      </Modal>

      <ItemFormModal
        key={formKey}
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
    categoryId: item?.categoryId ?? '',
    name: item?.name ?? '',
    description: item?.description ?? '',
    basePriceRupees: item ? (item.basePrice / 100).toFixed(2) : '',
    isVeg: item?.isVeg ?? true,
    cgstRate: item?.cgstRate ?? 250,
    sgstRate: item?.sgstRate ?? 250,
  });

  // The category dropdown shows the first category until the user picks one, so use the same value when saving.
  const categoryId = form.categoryId || categories[0]?.id || '';
  const priceOk = form.basePriceRupees !== '' && !isNaN(parseFloat(form.basePriceRupees)) && parseFloat(form.basePriceRupees) >= 0;
  const canSave = !!categoryId && form.name.trim().length > 0 && priceOk;

  const save = useMutation({
    mutationFn: () => {
      const data = {
        categoryId, name: form.name.trim(),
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
          {categories.length === 0 && (
            <p className="text-xs text-amber-700 bg-amber-50 rounded p-2 mt-1">Add a category first (on the Menu page), then add the item.</p>
          )}
          <select className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" aria-label="Category"
            value={categoryId} onChange={(e) => setForm((f) => ({ ...f, categoryId: e.target.value }))}>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div>
          <label className="text-sm font-medium text-gray-700">Name</label>
          <input className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" aria-label="Item name" value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
        </div>
        <div>
          <label className="text-sm font-medium text-gray-700">Price (₹)</label>
          <input type="number" step="0.50" min="0" className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" aria-label="Item price in rupees"
            value={form.basePriceRupees} onChange={(e) => setForm((f) => ({ ...f, basePriceRupees: e.target.value }))} />
        </div>
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={form.isVeg} onChange={(e) => setForm((f) => ({ ...f, isVeg: e.target.checked }))} />
            Veg
          </label>
        </div>
        <Button className="w-full" onClick={() => save.mutate()} loading={save.isPending} disabled={!canSave}>
          {item ? 'Save Changes' : 'Add Item'}
        </Button>
      </div>
    </Modal>
  );
}
