import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { inventory, menu, rupeesDisplay } from '../../lib/api';
import type { InventoryItem, LowStockItem, Recipe } from '@restrobill/shared';
import { Button, Input, Badge } from '../../components';

export default function InventoryPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'dashboard'|'items'|'suppliers'|'purchases'|'stock'|'counts'|'recipes'|'reports'>('dashboard');

  const { data: settings } = useQuery({ queryKey: ['inventory-settings'], queryFn: inventory.settings });
  const { data: lowStock = [], isLoading: lowLoading } = useQuery({ queryKey: ['low-stock'], queryFn: inventory.lowStock });

  const enableInventory = useMutation({
    mutationFn: () => inventory.updateSettings({ inventoryEnabled: true }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['inventory-settings'] }); toast.success('Inventory module enabled'); },
    onError: (e: Error) => toast.error(e.message),
  });

  const nav = (label: string, t: typeof tab, active: boolean) => (
    <button onClick={() => setTab(t)} className={`px-3 py-2 rounded-lg text-sm font-medium transition ${active ? 'bg-brand-50 text-brand-700 border border-brand-200' : 'text-gray-600 hover:bg-gray-100'}`}>
      {label}
    </button>
  );

  if (lowLoading) return <div className="p-6 text-gray-500">Loading…</div>;

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Inventory</h1>
        <div className="flex gap-2">
          {!settings?.inventoryEnabled && (
            <Button onClick={() => enableInventory.mutate()} size="sm">Enable Inventory Module</Button>
          )}
        </div>
      </div>

      {/* Settings strip */}
      <section className="bg-white rounded-xl border p-4 space-y-3">
        <h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider">Module settings</h2>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg border">
            <span className="text-sm text-gray-700">Low-stock alerts</span>
            <label className="relative inline-flex items-center cursor-pointer">
              <input type="checkbox" className="sr-only peer" defaultChecked={settings?.lowStockAlertsEnabled ?? false} readOnly />
              <span className={`w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer-focus:ring-2 ring-brand-500 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-brand-600`}></span>
            </label>
          </div>
          <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg border">
            <span className="text-sm text-gray-700">Deduct stock at</span>
            <span className="text-sm font-medium">{settings?.stockDeductionTiming === 'at_bill' ? 'Bill' : 'KOT'}</span>
          </div>
          <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg border">
            <span className="text-sm text-gray-700">Negative stock</span>
            <span className="text-sm font-medium capitalize">{settings?.negativeStockPolicy ?? 'warn'}</span>
          </div>
        </div>
        <p className="text-xs text-gray-500">Change these on the Settings screen. Stock is deducted per the menu item's recipe (or item-wise) and restored on cancellation/refund.</p>
      </section>

      {/* Low-stock alerts */}
      <section className="bg-white rounded-xl border">
        <div className="flex items-center justify-between p-4 border-b">
          <h2 className="font-semibold text-gray-900">Low-stock alerts <span className="text-xs font-normal text-gray-500">({lowStock.length})</span></h2>
          {lowStock.length > 0 && <Badge variant="red">Needs attention</Badge>}
        </div>
        {lowStock.length === 0 ? (
          <div className="p-6 text-gray-500 text-center">No low-stock items.</div>
        ) : (
          <div className="divide-y">
            {lowStock.map((i) => (
              <div key={i.inventoryItemId} className="flex items-center justify-between p-4">
                <div>
                  <span className="font-medium">{i.inventoryItemName}</span>
                  <p className="text-xs text-gray-500">Current: {i.currentStock.toFixed(2)} {i.unit} · Min: {i.minStock} {i.unit}</p>
                </div>
                <div className="text-right">
                  <span className="text-sm font-medium text-red-700">{i.currentStock.toFixed(2)} {i.unit}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Quick navigation */}
      <section className="bg-white rounded-xl border p-4">
        <h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider mb-3">Quick actions</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {nav('Stock items', 'items', tab === 'items')}
          {nav('Suppliers', 'suppliers', tab === 'suppliers')}
          {nav('Purchases (GRN)', 'purchases', tab === 'purchases')}
          {nav('Stock movements', 'stock', tab === 'stock')}
          {nav('Stock counts', 'counts', tab === 'counts')}
          {nav('Recipes', 'recipes', tab === 'recipes')}
          {nav('Day-end report', 'reports', tab === 'reports')}
        </div>
      </section>

      {tab === 'items' && <InventoryItems qc={qc} />}
      {tab === 'suppliers' && <InventorySuppliers qc={qc} />}
      {tab === 'purchases' && <InventoryPurchases qc={qc} />}
      {tab === 'stock' && <InventoryStock qc={qc} />}
      {tab === 'counts' && <InventoryCounts qc={qc} />}
      {tab === 'recipes' && <InventoryRecipes qc={qc} />}
      {tab === 'reports' && <InventoryReports qc={qc} />}
    </div>
  );
}

// ─── Sub-pages (lazy rendered) ─────────────────────────────────────────────

function InventoryItems({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const { data: items = [], isLoading } = useQuery({ queryKey: ['inventory-items'], queryFn: () => inventory.listItems(true) });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', sku: '', category: '', purchaseUnit: 'piece' as const, storageUnit: 'piece' as const, recipeUnit: 'piece' as const, minStock: '0', lowStockAlert: false });
  const create = useMutation({
    mutationFn: () => inventory.createItem(form as any),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['inventory-items'] }); qc.invalidateQueries({ queryKey: ['low-stock'] }); setOpen(false); toast.success('Item created'); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-gray-900">Stock items</h2>
        <Button onClick={() => setOpen(true)}>+ Add Item</Button>
      </div>
      <div className="bg-white rounded-xl border divide-y">
        {items.length === 0 ? <div className="p-6 text-gray-500 text-center">No stock items yet.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr><th className="text-left p-3">Name</th><th className="text-left p-3">SKU</th><th className="text-left p-3">Unit</th><th className="text-right p-3">Min stock</th><th className="text-right p-3">Alert</th><th className="text-right p-3">Stock</th><th className="text-right p-3">Action</th></tr>
              </thead>
              <tbody className="divide-y">
                {items.map((i) => (
                  <tr key={i.id} className="hover:bg-gray-50">
                    <td className="p-3 font-medium">{i.name}</td>
                    <td className="p-3 text-gray-600">{i.sku ?? '—'}</td>
                    <td className="p-3 text-gray-600">{i.storageUnit}</td>
                    <td className="p-3 text-right text-gray-600">{i.minStock}</td>
                    <td className="p-3 text-right">{i.lowStockAlert ? <Badge variant="yellow">Yes</Badge> : <span className="text-gray-400 text-xs">—</span>}</td>
                    <td className="p-3 text-right font-mono text-gray-700">—</td>
                    <td className="p-3 text-right"><Button variant="ghost" size="sm">Edit</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <ModalWrap open={open} onClose={() => setOpen(false)} title="Add stock item">
        <div className="space-y-4">
          <Input label="Item name" value={form.name} onChange={(e) => setForm({...form, name: e.target.value})} />
          <Input label="SKU (optional)" value={form.sku} onChange={(e) => setForm({...form, sku: e.target.value})} />
          <Input label="Category (optional)" value={form.category} onChange={(e) => setForm({...form, category: e.target.value})} />
          <div className="grid grid-cols-3 gap-3">
            <div><label className="text-xs font-medium text-gray-600 block mb-1">Purchase unit</label><select className="w-full border rounded-lg px-3 py-2 text-sm" value={form.purchaseUnit} onChange={(e) => setForm({...form, purchaseUnit: e.target.value as any})}><option>kg</option><option>g</option><option>l</option><option>ml</option><option>piece</option><option>pack</option></select></div>
            <div><label className="text-xs font-medium text-gray-600 block mb-1">Storage unit</label><select className="w-full border rounded-lg px-3 py-2 text-sm" value={form.storageUnit} onChange={(e) => setForm({...form, storageUnit: e.target.value as any})}><option>kg</option><option>g</option><option>l</option><option>ml</option><option>piece</option><option>pack</option></select></div>
            <div><label className="text-xs font-medium text-gray-600 block mb-1">Recipe unit</label><select className="w-full border rounded-lg px-3 py-2 text-sm" value={form.recipeUnit} onChange={(e) => setForm({...form, recipeUnit: e.target.value as any})}><option>kg</option><option>g</option><option>l</option><option>ml</option><option>piece</option><option>pack</option></select></div>
          </div>
          <Input label="Min stock (storage units)" type="number" value={form.minStock} onChange={(e) => setForm({...form, minStock: e.target.value})} />
          <label className="flex items-center gap-2"><input type="checkbox" checked={form.lowStockAlert} onChange={(e) => setForm({...form, lowStockAlert: e.target.checked})} /> Low-stock alert</label>
          <Button className="w-full" onClick={() => create.mutate()} loading={create.isPending}>Create item</Button>
        </div>
      </ModalWrap>
    </div>
  );
}

function ModalWrap({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between p-4 border-b">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">&times;</button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

function InventorySuppliers({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const { data: suppliers = [], isLoading } = useQuery({ queryKey: ['inventory-suppliers'], queryFn: () => inventory.listSuppliers(true) });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', email: '', gstin: '', address: '' });
  const create = useMutation({
    mutationFn: () => inventory.createSupplier(form as any),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['inventory-suppliers'] }); setOpen(false); toast.success('Supplier created'); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-gray-900">Suppliers</h2>
        <Button onClick={() => setOpen(true)}>+ Add Supplier</Button>
      </div>
      <div className="bg-white rounded-xl border divide-y">
        {suppliers.length === 0 ? <div className="p-6 text-gray-500 text-center">No suppliers yet.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50"><tr><th className="text-left p-3">Name</th><th className="text-left p-3">Phone</th><th className="text-left p-3">GSTIN</th><th className="text-left p-3">Address</th></tr></thead>
              <tbody className="divide-y">
                {suppliers.map((s) => (
                  <tr key={s.id} className="hover:bg-gray-50"><td className="p-3 font-medium">{s.name}</td><td className="p-3 text-gray-600">{s.phone ?? '—'}</td><td className="p-3 text-gray-600">{s.gstin ?? '—'}</td><td className="p-3 text-gray-600">{s.address ?? '—'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <ModalWrap open={open} onClose={() => setOpen(false)} title="Add supplier">
        <div className="space-y-4">
          <Input label="Supplier name" value={form.name} onChange={(e) => setForm({...form, name: e.target.value})} />
          <Input label="Phone" value={form.phone} onChange={(e) => setForm({...form, phone: e.target.value})} />
          <Input label="Email" value={form.email} onChange={(e) => setForm({...form, email: e.target.value})} />
          <Input label="GSTIN" value={form.gstin} onChange={(e) => setForm({...form, gstin: e.target.value})} />
          <Input label="Address" value={form.address} onChange={(e) => setForm({...form, address: e.target.value})} />
          <Button className="w-full" onClick={() => create.mutate()} loading={create.isPending}>Create supplier</Button>
        </div>
      </ModalWrap>
    </div>
  );
}

function InventoryPurchases({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const { data: purchases = [], isLoading } = useQuery({ queryKey: ['inventory-purchases'], queryFn: () => inventory.listPurchases() });
  const { data: items = [] } = useQuery({ queryKey: ['inventory-items-purchase'], queryFn: () => inventory.listItems(true) });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ supplierId: '', purchaseDate: new Date().toISOString().slice(0,10), invoiceNo: '', items: [{ inventoryItemId: '', quantity: '1', unit: 'piece', unitCost: '0', batchNo: '', mfgDate: '', expiryDate: '' }] });
  const create = useMutation({
    mutationFn: () => inventory.createPurchase({ ...form, items: form.items.map((it: any) => ({ ...it, quantity: Number(it.quantity), unitCost: Number(it.unitCost) })) } as any),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['inventory-purchases'] }); qc.invalidateQueries({ queryKey: ['inventory-items'] }); qc.invalidateQueries({ queryKey: ['low-stock'] }); setOpen(false); toast.success('Purchase recorded'); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-gray-900">Purchases / GRN</h2>
        <Button onClick={() => setOpen(true)}>+ Record Purchase</Button>
      </div>
      <div className="bg-white rounded-xl border divide-y">
        {purchases.length === 0 ? <div className="p-6 text-gray-500 text-center">No purchases yet.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50"><tr><th className="text-left p-3">Date</th><th className="text-left p-3">Supplier</th><th className="text-left p-3">Invoice</th><th className="text-right p-3">Total</th><th className="text-left p-3">Status</th></tr></thead>
              <tbody className="divide-y">
                {purchases.map((p) => (
                  <tr key={p.id} className="hover:bg-gray-50"><td className="p-3">{p.purchaseDate.slice(0,10)}</td><td className="p-3 font-medium">{p.supplierId ? 'Supplier' : '—'}</td><td className="p-3 text-gray-600">{p.invoiceNo ?? '—'}</td><td className="p-3 text-right font-mono">{rupeesDisplay(p.totalAmount)}</td><td className="p-3"><Badge variant="green">{p.status}</Badge></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <ModalWrap open={open} onClose={() => setOpen(false)} title="Record purchase">
        <div className="space-y-4">
          <Input label="Purchase date" type="date" value={form.purchaseDate} onChange={(e) => setForm({...form, purchaseDate: e.target.value})} />
          <Input label="Invoice number (optional)" value={form.invoiceNo} onChange={(e) => setForm({...form, invoiceNo: e.target.value})} />
          <div className="border rounded-lg p-3 bg-gray-50">
            <h3 className="text-xs font-semibold text-gray-600 mb-2">Items</h3>
            {form.items.map((it: any, idx: number) => (
              <div key={idx} className="grid grid-cols-4 gap-2 mb-2">
                <select className="border rounded-lg px-3 py-2 text-sm" aria-label="Item" value={it.inventoryItemId} onChange={(e) => { const i=[...form.items]; i[idx]={...i[idx], inventoryItemId:e.target.value}; setForm({...form, items:i}); }}>
                  <option value="">Select item</option>
                  {items.map((itm: any) => <option key={itm.id} value={itm.id}>{itm.name}</option>)}
                </select>
                <Input label="Qty" type="number" value={it.quantity} onChange={(e) => { const i=[...form.items]; i[idx]={...i[idx], quantity:e.target.value}; setForm({...form, items:i}); }} />
                <Input label="Unit" data-testid="purchase-unit-input" value={it.unit} onChange={(e) => { const i=[...form.items]; i[idx]={...i[idx], unit:e.target.value}; setForm({...form, items:i}); }} />
                <Input label="Unit cost (₹)" type="number" value={it.unitCost} onChange={(e) => { const i=[...form.items]; i[idx]={...i[idx], unitCost:e.target.value}; setForm({...form, items:i}); }} />
              </div>
            ))}
            <Button variant="secondary" size="sm" onClick={() => setForm({...form, items:[...form.items, { inventoryItemId:'', quantity:'1', unit:'piece', unitCost:'0', batchNo:'', mfgDate:'', expiryDate:'' }]})}>+ Add item</Button>
          </div>
          <Button className="w-full" onClick={() => create.mutate()} loading={create.isPending}>Record purchase</Button>
        </div>
      </ModalWrap>
    </div>
  );
}

function InventoryStock({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const { data: items = [], isLoading } = useQuery({ queryKey: ['inventory-items'], queryFn: () => inventory.listItems(true) });
  const { data: movements = [], isLoading: mLoading } = useQuery({ queryKey: ['inventory-movements'], queryFn: () => inventory.listMovements() });
  if (isLoading || mLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold text-gray-900">Stock movements</h2>
      <div className="bg-white rounded-xl border divide-y">
        {movements.length === 0 ? <div className="p-6 text-gray-500 text-center">No movements yet.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50"><tr><th className="text-left p-3">Time</th><th className="text-left p-3">Item</th><th className="text-center p-3">Type</th><th className="text-right p-3">Qty</th><th className="text-left p-3">Unit</th><th className="text-left p-3">Reason</th><th className="text-left p-3">By</th></tr></thead>
              <tbody className="divide-y">
                {movements.slice(0, 50).map((m) => (
                  <tr key={m.id} className="hover:bg-gray-50"><td className="p-3 text-gray-600 text-sm">{m.createdAt.slice(0,16)}</td><td className="p-3 font-medium">{m.inventoryItemName}</td><td className="p-3 text-center"><Badge variant={m.type==='purchase'?'green':m.type==='usage'?'red':m.type==='wastage'?'yellow':'blue'}>{m.type}</Badge></td><td className="p-3 text-right font-mono">{m.quantity>=0?'+':''}{m.quantity.toFixed(2)}</td><td className="p-3 text-gray-600">{m.unit}</td><td className="p-3 text-gray-600 text-sm">{m.reason ?? '—'}</td><td className="p-3 text-gray-600 text-sm">{m.createdByName ?? m.createdBy}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function InventoryCounts({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const { data: counts = [], isLoading } = useQuery({ queryKey: ['inventory-counts'], queryFn: () => inventory.listCounts() });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ countDate: new Date().toISOString().slice(0,10), notes: '' });
  const create = useMutation({
    mutationFn: () => inventory.createCount(form as any),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['inventory-counts'] }); setOpen(false); toast.success('Stock count started'); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-gray-900">Stock counts</h2>
        <Button onClick={() => setOpen(true)}>+ New Count</Button>
      </div>
      <div className="bg-white rounded-xl border divide-y">
        {counts.length === 0 ? <div className="p-6 text-gray-500 text-center">No stock counts yet.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50"><tr><th className="text-left p-3">Date</th><th className="text-left p-3">Status</th><th className="text-left p-3">Created by</th><th className="text-left p-3">Notes</th></tr></thead>
              <tbody className="divide-y">
                {counts.map((c) => (
                  <tr key={c.id} className="hover:bg-gray-50"><td className="p-3">{c.countDate.slice(0,10)}</td><td className="p-3"><Badge variant={c.status==='approved'?'green':c.status==='counted'?'blue':'gray'}>{c.status}</Badge></td><td className="p-3 text-gray-600">{c.createdByName ?? c.createdBy}</td><td className="p-3 text-gray-600 text-sm">{c.notes ?? '—'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <ModalWrap open={open} onClose={() => setOpen(false)} title="New stock count">
        <div className="space-y-4">
          <Input label="Count date" type="date" value={form.countDate} onChange={(e) => setForm({...form, countDate: e.target.value})} />
          <Input label="Notes (optional)" value={form.notes} onChange={(e) => setForm({...form, notes: e.target.value})} />
          <p className="text-xs text-gray-500">Items are seeded from current stock; count each item and approve to post adjustments.</p>
          <Button className="w-full" onClick={() => create.mutate()} loading={create.isPending}>Start count</Button>
        </div>
      </ModalWrap>
    </div>
  );
}

function InventoryRecipes({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const { data: recipes = [], isLoading } = useQuery({ queryKey: ['inventory-recipes'], queryFn: () => inventory.listRecipes() });
  const { data: items = [] } = useQuery({ queryKey: ['inventory-items'], queryFn: () => inventory.listItems(true) });
  const { data: menuItems = [], isLoading: menuLoading } = useQuery({ queryKey: ['menu-items'], queryFn: () => menu.listItems() });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ menuItemId: '', deductionMode: 'recipe_wise' as const, ingredients: [{ inventoryItemId: '', quantity: 1, unit: 'piece' as const }] });
  const create = useMutation({
    mutationFn: () => inventory.createRecipe({
      ...form,
      ingredients: form.ingredients.map((ing: any) => ({
        ...ing,
        quantity: Number(ing.quantity),
      })),
    } as any),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['inventory-recipes'] }); setOpen(false); toast.success('Recipe created'); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (isLoading || menuLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-gray-900">Recipes</h2>
        <Button onClick={() => setOpen(true)}>+ Add Recipe</Button>
      </div>
      <p className="text-sm text-gray-500">Link stock items to menu items/variants/add-ons so stock is deducted when dishes are sold.</p>
      <div className="bg-white rounded-xl border divide-y">
        {recipes.length === 0 ? <div className="p-6 text-gray-500 text-center">No recipes yet.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50"><tr><th className="text-left p-3">Menu item</th><th className="text-left p-3">Mode</th><th className="text-left p-3">Ingredients</th><th className="text-left p-3">Yield</th><th className="text-left p-3">Wastage</th></tr></thead>
              <tbody className="divide-y">
                {recipes.map((r) => (
                  <tr key={r.id} className="hover:bg-gray-50"><td className="p-3 font-medium">{r.menuItemName}</td><td className="p-3 text-gray-600 capitalize">{r.deductionMode}</td><td className="p-3 text-gray-600 text-sm">{r.ingredients.map((ig)=>`${ig.quantity} ${ig.unit}`).join(', ')}</td><td className="p-3 text-gray-600">{r.yieldQty} {r.yieldUnit}</td><td className="p-3 text-gray-600">{r.wastagePct}%</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <ModalWrap open={open} onClose={() => setOpen(false)} title="Add recipe">
        <div className="space-y-4">
          <div>
            <label className="text-xs font-medium text-gray-600 block mb-1">Menu item</label>
            <select className="w-full border rounded-lg px-3 py-2 text-sm" value={form.menuItemId} onChange={(e) => setForm({...form, menuItemId: e.target.value})}>
              <option value="">Select menu item</option>
              {menuItems.map((it: any) => <option key={it.id} value={it.id}>{it.name}</option>)}
            </select>
          </div>
          <div className="border rounded-lg p-3 bg-gray-50">
            <h3 className="text-xs font-semibold text-gray-600 mb-2">Ingredients</h3>
            {form.ingredients.map((ing: any, idx: number) => (
              <div key={idx} className="grid grid-cols-4 gap-2 mb-2">
                <select className="border rounded-lg px-3 py-2 text-sm" value={ing.inventoryItemId} onChange={(e) => { const i=[...form.ingredients]; i[idx]={...i[idx], inventoryItemId:e.target.value}; setForm({...form, ingredients:i}); }}>
                  <option value="">Select stock item</option>
                  {items.map((it: any) => <option key={it.id} value={it.id}>{it.name}</option>)}
                </select>
                <Input label="Qty" type="number" value={String(ing.quantity)} onChange={(e) => { const i=[...form.ingredients]; i[idx]={...i[idx], quantity: Number(e.target.value)}; setForm({...form, ingredients:i}); }} />
                <select className="border rounded-lg px-3 py-2 text-sm" value={ing.unit} onChange={(e) => { const i=[...form.ingredients]; i[idx]={...i[idx], unit:e.target.value as any}; setForm({...form, ingredients:i}); }}>
                  <option>kg</option><option>g</option><option>l</option><option>ml</option><option>piece</option><option>pack</option>
                </select>
              </div>
            ))}
            <Button variant="secondary" size="sm" onClick={() => setForm({...form, ingredients:[...form.ingredients, { inventoryItemId: '', quantity: 1, unit: 'piece' as const }]})}>+ Add ingredient</Button>
          </div>
          <Button className="w-full" onClick={() => create.mutate()} loading={create.isPending}>Create recipe</Button>
        </div>
      </ModalWrap>
    </div>
  );
}

function InventoryReports({ qc }: { qc: ReturnType<typeof useQueryClient> }) {
  const [from, setFrom] = useState(new Date().toISOString().slice(0,10));
  const [to, setTo] = useState(new Date().toISOString().slice(0,10));
  const { data: rows = [], isLoading } = useQuery({ queryKey: ['inventory-day-report', from, to], queryFn: () => inventory.dayReport(from, to), enabled: !!from && !!to });
  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  const totalVariance = rows.reduce((s, r) => s + r.variancePaise, 0);
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold text-gray-900">Day-end inventory report</h2>
      <div className="bg-white rounded-xl border p-4 space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div><label className="text-xs font-medium text-gray-600 block mb-1">From</label><input type="date" className="w-full border rounded-lg px-3 py-2 text-sm" value={from} onChange={(e)=>setFrom(e.target.value)} /></div>
          <div><label className="text-xs font-medium text-gray-600 block mb-1">To</label><input type="date" className="w-full border rounded-lg px-3 py-2 text-sm" value={to} onChange={(e)=>setTo(e.target.value)} /></div>
        </div>
        <p className="text-xs text-gray-500">Shows opening, purchases, used, wasted, adjusted, closing stock per item, plus variance vs the last approved count.</p>
      </div>
      <div className="bg-white rounded-xl border divide-y">
        <div className="bg-gray-50 p-3 text-right font-mono text-sm">Total variance value: {rupeesDisplay(totalVariance)}</div>
        {rows.length === 0 ? <div className="p-6 text-gray-500 text-center">No data for this range.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50"><tr><th className="text-left p-3">Item</th><th className="text-right p-3">Opening</th><th className="text-right p-3">Purchases</th><th className="text-right p-3">Used</th><th className="text-right p-3">Wasted</th><th className="text-right p-3">Adjusted</th><th className="text-right p-3">Closing</th><th className="text-right p-3">Variance</th></tr></thead>
              <tbody className="divide-y">
                {rows.map((r) => (
                  <tr key={r.inventoryItemId} className="hover:bg-gray-50"><td className="p-3 font-medium">{r.inventoryItemName}</td><td className="p-3 text-right">{r.openingStock.toFixed(2)}</td><td className="p-3 text-right">{r.purchases.toFixed(2)}</td><td className="p-3 text-right">{r.used.toFixed(2)}</td><td className="p-3 text-right">{r.wasted.toFixed(2)}</td><td className="p-3 text-right">{r.adjusted.toFixed(2)}</td><td className="p-3 text-right font-medium">{r.closingStock.toFixed(2)}</td><td className="p-3 text-right font-mono text-gray-600">{r.expectedVsCounted === null ? '—' : (r.expectedVsCounted>0?'+':'')+r.expectedVsCounted.toFixed(2)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
