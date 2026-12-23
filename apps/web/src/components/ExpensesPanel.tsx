import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import type { Expense, ExpenseConfig } from '@restrobill/shared';
import { billingConfigApi, expensesApi, opsConfigApi, rupeesDisplay } from '../lib/api';
import { Badge, Button, Input, Modal } from './index';
import { PhotoPicker } from './PhotoPicker';
import { useCan } from '../lib/permissions';

const toPaise = (v: string): number => Math.round((parseFloat(v) || 0) * 100);

type Tab = 'spend' | 'waiting' | 'repeat' | 'settings';

/**
 * Money spent. Used on the Admin and the POS screens: add an expense (with a camera photo of the bill), approve the big
 * ones, cancel a mistake, set up rent and salary that repeat, and (for the owner) the categories, vendors and rules.
 * An expense is never edited or deleted: a mistake is cancelled with a reason that is kept.
 */
export default function ExpensesPanel() {
  const qc = useQueryClient();
  const can = useCan();
  const [tab, setTab] = useState<Tab>('spend');
  const { data: ops } = useQuery({ queryKey: ['ops-config'], queryFn: opsConfigApi.get });
  const { data: billing } = useQuery({ queryKey: ['billing-config'], queryFn: billingConfigApi.get });
  const { data: list = [] } = useQuery({ queryKey: ['expenses'], queryFn: () => expensesApi.list({}), refetchInterval: 20_000 });
  const refresh = (): void => { void qc.invalidateQueries({ queryKey: ['expenses'] }); void qc.invalidateQueries({ queryKey: ['expenses-repeat'] }); void qc.invalidateQueries({ queryKey: ['cashflow'] }); };

  if (!ops || !billing) return <div className="p-6 text-gray-500">Loading…</div>;
  const cfg = ops.expenses;
  const waiting = list.filter((e) => e.status === 'pending' && !e.voided);

  if (!cfg.enabled && !can('settings.general')) return <div className="p-6 text-gray-600">Expenses are switched off.</div>;

  const tabs: { id: Tab; label: string; show: boolean }[] = [
    { id: 'spend', label: 'Money spent', show: true },
    { id: 'waiting', label: `Waiting for approval${waiting.length ? ` (${waiting.length})` : ''}`, show: can('expenses.approve') },
    { id: 'repeat', label: 'Repeating', show: cfg.recurringEnabled && can('expenses.manage') },
    { id: 'settings', label: 'Settings', show: can('settings.general') },
  ];

  return (
    <div className="p-6 max-w-4xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Expenses</h1>
        <p className="text-sm text-gray-500">Money spent on the restaurant. Cash expenses come out of the day&apos;s cash drawer.</p>
      </div>
      <div className="flex gap-2 flex-wrap">
        {tabs.filter((t) => t.show).map((t) => (
          <button key={t.id} data-testid={`exp-tab-${t.id}`} onClick={() => setTab(t.id)}
            className={`px-3 py-1.5 rounded border text-sm ${tab === t.id ? 'bg-brand-600 text-white border-brand-600' : 'bg-white'}`}>{t.label}</button>
        ))}
      </div>
      {tab === 'spend' && <Spend list={list} cfg={cfg} modes={billing.paymentModes.filter((m) => m.enabled)} refresh={refresh} />}
      {tab === 'waiting' && <Waiting list={waiting} refresh={refresh} />}
      {tab === 'repeat' && <Repeating cfg={cfg} modes={billing.paymentModes.filter((m) => m.enabled)} refresh={refresh} />}
      {tab === 'settings' && <Settings cfg={cfg} />}
    </div>
  );
}

function statusBadge(e: Expense): React.ReactNode {
  if (e.voided) return <Badge variant="gray">Cancelled</Badge>;
  if (e.status === 'pending') return <Badge variant="yellow">Waiting</Badge>;
  if (e.status === 'rejected') return <Badge variant="red">Refused</Badge>;
  return <Badge variant="green">Approved</Badge>;
}

function Spend({ list, cfg, modes, refresh }: { list: Expense[]; cfg: ExpenseConfig; modes: { id: string; name: string }[]; refresh: () => void }) {
  const can = useCan();
  const empty = { categoryId: '', vendorId: '', amount: '', mode: modes[0]?.id ?? 'cash', note: '', photo: '' };
  const [f, setF] = useState(empty);
  const [voiding, setVoiding] = useState<Expense | null>(null);
  const [why, setWhy] = useState('');
  const [photoOf, setPhotoOf] = useState<Expense | null>(null);
  const cats = cfg.categories.filter((c) => c.enabled);
  const vendors = cfg.vendors.filter((v) => v.enabled);
  useEffect(() => { if (!f.categoryId && cats[0]) setF((x) => ({ ...x, categoryId: cats[0].id })); }, [cats, f.categoryId]);

  const amount = toPaise(f.amount);
  const photoNeeded = cfg.photoAbove > 0 && amount > cfg.photoAbove;
  const waitsForApproval = cfg.approveAbove > 0 && amount > cfg.approveAbove && !can('expenses.approve');

  const add = useMutation({
    mutationFn: () => expensesApi.add({ categoryId: f.categoryId, vendorId: f.vendorId || null, amount, mode: f.mode, note: f.note, photo: f.photo || undefined }),
    onSuccess: (e) => { toast.success(e.status === 'pending' ? 'Saved. It waits for somebody to approve it.' : 'Expense saved'); setF({ ...empty, categoryId: f.categoryId, mode: f.mode }); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const cancel = useMutation({
    mutationFn: () => expensesApi.void(voiding!.id, why.trim()),
    onSuccess: () => { toast.success('Expense cancelled'); setVoiding(null); setWhy(''); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const seePhoto = useMutation({ mutationFn: (id: string) => expensesApi.one(id), onSuccess: (e) => setPhotoOf(e), onError: (e: Error) => toast.error(e.message) });

  const total = list.filter((e) => e.status === 'approved' && !e.voided).reduce((s, e) => s + e.amount, 0);

  return (
    <div className="space-y-4">
      {cfg.enabled && can('expenses.add') && (
        <section className="bg-white border rounded-lg p-4 space-y-3" data-testid="expense-form">
          <h2 className="font-semibold">Add an expense</h2>
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="text-sm">Category
              <select className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" data-testid="exp-category" value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
                {cats.map((c) => <option key={c.id} value={c.id}>{c.name}{c.hindiName ? ` (${c.hindiName})` : ''}</option>)}
              </select></label>
            <label className="text-sm">Vendor (optional)
              <select className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" data-testid="exp-vendor" value={f.vendorId} onChange={(e) => setF({ ...f, vendorId: e.target.value })}>
                <option value="">—</option>
                {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select></label>
            <label className="text-sm">Amount ₹
              <Input type="number" min="0" step="0.01" data-testid="exp-amount" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
            <label className="text-sm">Paid with
              <select className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" data-testid="exp-mode" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>
                {modes.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select></label>
            <label className="text-sm sm:col-span-2">What was it for{cfg.noteRequired ? '' : ' (optional)'}
              <Input data-testid="exp-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. Atta, oil and sugar" /></label>
          </div>
          <PhotoPicker value={f.photo} onChange={(photo) => setF({ ...f, photo })} label={photoNeeded ? 'Photo of the bill (needed for this amount)' : 'Photo of the bill (optional)'} />
          {waitsForApproval && <p className="text-xs text-amber-700" data-testid="exp-will-wait">This is more than ₹{(cfg.approveAbove / 100).toFixed(2)}, so it will wait for somebody to approve it before it counts.</p>}
          <Button data-testid="exp-save" loading={add.isPending} disabled={amount <= 0 || !f.categoryId || (photoNeeded && !f.photo) || (cfg.noteRequired && !f.note.trim())} onClick={() => add.mutate()}>Save expense</Button>
        </section>
      )}

      <section className="bg-white border rounded-lg p-4">
        <div className="flex justify-between items-baseline mb-2">
          <h2 className="font-semibold">Recent expenses</h2>
          <span className="text-sm text-gray-600">Counted: <b data-testid="exp-total">{rupeesDisplay(total)}</b></span>
        </div>
        {list.length === 0 && <p className="text-sm text-gray-400 py-4 text-center">Nothing spent yet.</p>}
        <div className="divide-y">
          {list.map((e) => (
            <div key={e.id} className="py-2 flex items-start justify-between gap-3 text-sm" data-testid="expense-row" data-category={e.categoryName}>
              <div className="min-w-0">
                <div className="font-medium">{e.categoryName}{e.vendorName ? ` · ${e.vendorName}` : ''} {statusBadge(e)}</div>
                <div className="text-xs text-gray-500">{e.day} · {e.modeName} · {e.createdByName}{e.note ? ` · ${e.note}` : ''}{e.recurringId ? ' · repeating' : ''}</div>
                {e.voided && <div className="text-xs text-gray-500">Cancelled by {e.voidedByName}: {e.voidReason}</div>}
                {e.status === 'rejected' && <div className="text-xs text-red-600">Refused: {e.decisionNote}</div>}
              </div>
              <div className="text-right shrink-0">
                <div className={`font-semibold ${e.voided || e.status !== 'approved' ? 'line-through text-gray-400' : ''}`}>{rupeesDisplay(e.amount)}</div>
                <div className="flex gap-2 justify-end">
                  {e.hasPhoto && <button className="text-xs text-brand-600 underline" data-testid="exp-photo" onClick={() => seePhoto.mutate(e.id)}>Photo</button>}
                  {can('expenses.manage') && !e.voided && <button className="text-xs text-red-600 underline" data-testid="exp-cancel" onClick={() => { setVoiding(e); setWhy(''); }}>Cancel</button>}
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      <Modal open={!!voiding} onClose={() => setVoiding(null)} title="Cancel this expense">
        {voiding && (
          <div className="space-y-3">
            <p className="text-sm">{voiding.categoryName} · {rupeesDisplay(voiding.amount)} · {voiding.day}. It stays in the list as cancelled, with your reason.</p>
            <Input data-testid="exp-cancel-reason" placeholder="Why is it cancelled?" value={why} onChange={(e) => setWhy(e.target.value)} />
            <Button variant="danger" className="w-full" data-testid="exp-cancel-confirm" loading={cancel.isPending} disabled={!why.trim()} onClick={() => cancel.mutate()}>Cancel the expense</Button>
          </div>
        )}
      </Modal>
      <Modal open={!!photoOf} onClose={() => setPhotoOf(null)} title="Photo of the bill">
        {photoOf?.photo && <img src={photoOf.photo} alt="The bill" className="w-full rounded border" data-testid="exp-photo-big" />}
      </Modal>
    </div>
  );
}

function Waiting({ list, refresh }: { list: Expense[]; refresh: () => void }) {
  const [note, setNote] = useState<Record<string, string>>({});
  const decide = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) => expensesApi.decide(id, approve, note[id]),
    onSuccess: (_e, v) => { toast.success(v.approve ? 'Approved' : 'Refused'); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (list.length === 0) return <p className="text-gray-400 py-8 text-center" data-testid="exp-none-waiting">Nothing is waiting.</p>;
  return (
    <div className="space-y-3">
      {list.map((e) => (
        <div key={e.id} className="bg-white border rounded-lg p-4 space-y-2" data-testid="exp-waiting-row">
          <div className="flex justify-between">
            <div>
              <div className="font-medium">{e.categoryName}{e.vendorName ? ` · ${e.vendorName}` : ''}</div>
              <div className="text-xs text-gray-500">{e.day} · {e.modeName} · asked by {e.createdByName}{e.note ? ` · ${e.note}` : ''}</div>
            </div>
            <div className="font-semibold">{rupeesDisplay(e.amount)}</div>
          </div>
          <Input placeholder="A line back (needed if you refuse)" value={note[e.id] ?? ''} onChange={(ev) => setNote({ ...note, [e.id]: ev.target.value })} />
          <div className="flex gap-2">
            <Button size="sm" data-testid={`exp-approve-${e.id}`} loading={decide.isPending} onClick={() => decide.mutate({ id: e.id, approve: true })}>Approve</Button>
            <Button size="sm" variant="secondary" data-testid={`exp-refuse-${e.id}`} onClick={() => decide.mutate({ id: e.id, approve: false })}>Refuse</Button>
          </div>
        </div>
      ))}
    </div>
  );
}

function Repeating({ cfg, modes, refresh }: { cfg: ExpenseConfig; modes: { id: string; name: string }[]; refresh: () => void }) {
  const cats = cfg.categories.filter((c) => c.enabled);
  const { data: list = [] } = useQuery({ queryKey: ['expenses-repeat'], queryFn: expensesApi.recurring });
  const [f, setF] = useState({ categoryId: cats[0]?.id ?? '', amount: '', mode: modes[0]?.id ?? 'cash', every: 'monthly', note: '' });
  const add = useMutation({
    mutationFn: () => expensesApi.addRecurring({ categoryId: f.categoryId, amount: toPaise(f.amount), mode: f.mode, every: f.every, note: f.note }),
    onSuccess: () => { toast.success('Set up. The first one is made today.'); setF({ ...f, amount: '', note: '' }); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const stop = useMutation({ mutationFn: (id: string) => expensesApi.stopRecurring(id), onSuccess: () => { toast.success('Stopped'); refresh(); }, onError: (e: Error) => toast.error(e.message) });
  return (
    <div className="space-y-4">
      <section className="bg-white border rounded-lg p-4 space-y-3">
        <h2 className="font-semibold">Rent, salary, gas — an expense that repeats</h2>
        <div className="grid sm:grid-cols-2 gap-3">
          <label className="text-sm">Category
            <select className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" data-testid="rec-category" value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
              {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label className="text-sm">Amount ₹ each time<Input type="number" min="0" data-testid="rec-amount" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
          <label className="text-sm">How often
            <select className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" data-testid="rec-every" value={f.every} onChange={(e) => setF({ ...f, every: e.target.value })}>
              <option value="daily">Every day</option><option value="weekly">Every week</option><option value="monthly">Every month</option></select></label>
          <label className="text-sm">Paid with
            <select className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>
              {modes.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
          <label className="text-sm sm:col-span-2">Note<Input data-testid="rec-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. Shop rent" /></label>
        </div>
        <Button data-testid="rec-save" loading={add.isPending} disabled={toPaise(f.amount) <= 0} onClick={() => add.mutate()}>Set it up</Button>
        <p className="text-xs text-gray-500">The first one is made today. After that it is made by itself on its day; it can never be made twice.</p>
      </section>
      <section className="bg-white border rounded-lg p-4">
        <h2 className="font-semibold mb-2">Set up</h2>
        {list.length === 0 && <p className="text-sm text-gray-400">None yet.</p>}
        {list.map((r) => (
          <div key={r.id} className="py-2 border-t first:border-t-0 flex justify-between items-center text-sm" data-testid="recurring-row">
            <div><div className="font-medium">{r.categoryName} · {rupeesDisplay(r.amount)} {r.every === 'daily' ? 'every day' : r.every === 'weekly' ? 'every week' : 'every month'}</div>
              <div className="text-xs text-gray-500">{r.status === 'active' ? `Next: ${r.nextDay}` : 'Stopped'}{r.note ? ` · ${r.note}` : ''}</div></div>
            {r.status === 'active' && <Button size="sm" variant="secondary" data-testid="rec-stop" onClick={() => stop.mutate(r.id)}>Stop</Button>}
          </div>
        ))}
      </section>
    </div>
  );
}

function Settings({ cfg }: { cfg: ExpenseConfig }) {
  const qc = useQueryClient();
  const [c, setC] = useState<ExpenseConfig>(cfg);
  useEffect(() => setC(cfg), [cfg]);
  const save = useMutation({
    mutationFn: () => opsConfigApi.save('expenses', c),
    onSuccess: () => { toast.success('Saved'); void qc.invalidateQueries({ queryKey: ['ops-config'] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const setCat = (i: number, p: Partial<ExpenseConfig['categories'][number]>): void => setC({ ...c, categories: c.categories.map((x, k) => (k === i ? { ...x, ...p } : x)) });
  const setVen = (i: number, p: Partial<ExpenseConfig['vendors'][number]>): void => setC({ ...c, vendors: c.vendors.map((x, k) => (k === i ? { ...x, ...p } : x)) });
  return (
    <div className="space-y-4" data-testid="expense-settings">
      <section className="bg-white border rounded-lg p-4 space-y-3">
        <h2 className="font-semibold">Rules</h2>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" data-testid="exp-set-enabled" checked={c.enabled} onChange={(e) => setC({ ...c, enabled: e.target.checked })} /> Expenses are on</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={c.noteRequired} onChange={(e) => setC({ ...c, noteRequired: e.target.checked })} /> A note is needed</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={c.recurringEnabled} onChange={(e) => setC({ ...c, recurringEnabled: e.target.checked })} /> Repeating expenses (rent, salary) are allowed</label>
        <div className="grid sm:grid-cols-2 gap-3">
          <label className="text-sm">Needs approval above ₹ (0 = never)<Input type="number" min="0" data-testid="exp-set-approve" value={c.approveAbove / 100} onChange={(e) => setC({ ...c, approveAbove: toPaise(e.target.value) })} /></label>
          <label className="text-sm">Needs a photo of the bill above ₹ (0 = never)<Input type="number" min="0" data-testid="exp-set-photo" value={c.photoAbove / 100} onChange={(e) => setC({ ...c, photoAbove: toPaise(e.target.value) })} /></label>
        </div>
      </section>
      <section className="bg-white border rounded-lg p-4 space-y-2">
        <h2 className="font-semibold">Categories</h2>
        {c.categories.map((x, i) => (
          <div key={x.id || i} className="flex gap-2 items-center" data-testid="cat-row">
            <Input value={x.name} aria-label="Category name" onChange={(e) => setCat(i, { name: e.target.value })} />
            <Input value={x.hindiName} aria-label="Hindi name" placeholder="Hindi (optional)" onChange={(e) => setCat(i, { hindiName: e.target.value })} />
            <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={x.enabled} onChange={(e) => setCat(i, { enabled: e.target.checked })} />On</label>
          </div>
        ))}
        <Button size="sm" variant="secondary" data-testid="cat-add" onClick={() => setC({ ...c, categories: [...c.categories, { id: '', name: '', hindiName: '', enabled: true }] })}>+ Add a category</Button>
      </section>
      <section className="bg-white border rounded-lg p-4 space-y-2">
        <h2 className="font-semibold">Vendors</h2>
        {c.vendors.map((x, i) => (
          <div key={x.id || i} className="flex gap-2 items-center" data-testid="vendor-row">
            <Input value={x.name} aria-label="Vendor name" placeholder="Name" onChange={(e) => setVen(i, { name: e.target.value })} />
            <Input value={x.phone} aria-label="Vendor phone" placeholder="Phone (optional)" onChange={(e) => setVen(i, { phone: e.target.value })} />
            <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={x.enabled} onChange={(e) => setVen(i, { enabled: e.target.checked })} />On</label>
          </div>
        ))}
        <Button size="sm" variant="secondary" data-testid="vendor-add" onClick={() => setC({ ...c, vendors: [...c.vendors, { id: '', name: '', phone: '', enabled: true }] })}>+ Add a vendor</Button>
      </section>
      <Button data-testid="exp-set-save" loading={save.isPending} onClick={() => save.mutate()}>Save expense settings</Button>
    </div>
  );
}
