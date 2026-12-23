import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import type { HoldRules, ReportRules } from '@restrobill/shared';
import { tables as tablesApi, opsConfigApi } from '../../lib/api';
import { Button, Modal, Badge, Input } from '../../components';
import { useCan } from '../../lib/permissions';

export default function TablesPage() {
  const qc = useQueryClient();
  const { data: tableList = [], isLoading } = useQuery({ queryKey: ['tables'], queryFn: tablesApi.list });
  const [creating, setCreating] = useState(false);
  const [bulkCount, setBulkCount] = useState(10);
  const [bulkMode, setBulkMode] = useState(false);
  const [form, setForm] = useState({ name: '', capacity: 4, section: '' });

  const create = useMutation({
    mutationFn: () => tablesApi.create(form.name, form.capacity, form.section),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['tables'] }); setCreating(false); toast.success('Table created'); },
    onError: (e: Error) => toast.error(e.message),
  });

  const bulkCreate = useMutation({
    mutationFn: () =>
      tablesApi.bulkCreate(
        Array.from({ length: bulkCount }, (_, i) => ({ name: `T${i + 1}`, capacity: 4 })),
      ),
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ['tables'] });
      setBulkMode(false);
      toast.success(`Created ${created.length} tables`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const del = useMutation({
    mutationFn: (id: string) => tablesApi.delete(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['tables'] }); toast.success('Table removed'); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;

  const statusColor = (s: string) => s === 'free' ? 'green' : s === 'occupied' ? 'red' : 'yellow';

  return (
    <div className="p-6 max-w-2xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Tables ({tableList.length})</h1>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => setBulkMode(true)}>Bulk Create</Button>
          <Button size="sm" onClick={() => setCreating(true)}>+ Add Table</Button>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
        {tableList.map((t) => (
          <div key={t.id} className="bg-white border rounded-xl p-4 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-lg">{t.name}</span>
              <Badge variant={statusColor(t.status) as 'green' | 'red' | 'yellow'}>{t.status}</Badge>
            </div>
            <div className="text-xs text-gray-500">Capacity: {t.capacity}{t.section ? ` · ${t.section}` : ''}</div>
            {t.hold && <div className="text-xs text-gray-600">On hold: {t.hold.reason || 'no reason'}</div>}
            {t.status === 'free' && (
              <Button variant="danger" size="sm" onClick={() => del.mutate(t.id)}>Remove</Button>
            )}
          </div>
        ))}
      </div>

      <HoldRulesPanel />

      {/* Add single */}
      <Modal open={creating} onClose={() => setCreating(false)} title="Add Table">
        <div className="space-y-4">
          <div>
            <label className="text-sm font-medium text-gray-700">Table Name</label>
            <input className="mt-1 w-full border rounded-lg px-3 py-2 text-sm"
              value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. Table 1, Bar 1" />
          </div>
          <div>
            <label className="text-sm font-medium text-gray-700">Capacity</label>
            <input type="number" min={1} className="mt-1 w-full border rounded-lg px-3 py-2 text-sm"
              value={form.capacity} onChange={(e) => setForm((f) => ({ ...f, capacity: parseInt(e.target.value) }))} />
          </div>
          <div>
            <label className="text-sm font-medium text-gray-700">Section (optional)</label>
            <input className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" aria-label="Section"
              value={form.section} onChange={(e) => setForm((f) => ({ ...f, section: e.target.value }))} placeholder="e.g. Garden, AC hall, Roof" />
          </div>
          <Button className="w-full" onClick={() => create.mutate()} loading={create.isPending}>Create</Button>
        </div>
      </Modal>

      {/* Bulk create */}
      <Modal open={bulkMode} onClose={() => setBulkMode(false)} title="Bulk Create Tables">
        <div className="space-y-4">
          <p className="text-sm text-gray-600">Creates T1, T2, … TN with capacity 4 each.</p>
          <div>
            <label className="text-sm font-medium text-gray-700">Number of tables</label>
            <input type="number" min={1} max={100} aria-label="Number of tables" className="mt-1 w-full border rounded-lg px-3 py-2 text-sm"
              value={bulkCount} onChange={(e) => setBulkCount(parseInt(e.target.value))} />
          </div>
          <Button className="w-full" onClick={() => bulkCreate.mutate()} loading={bulkCreate.isPending}>
            Create {bulkCount} tables
          </Button>
        </div>
      </Modal>
    </div>
  );
}

/**
 * The owner's rules for holding tables and services, and the warning level for the staff report. Everything here is a
 * setting; the POS follows it at once.
 */
function HoldRulesPanel() {
  const qc = useQueryClient();
  const can = useCan();
  const { data } = useQuery({ queryKey: ['ops-config'], queryFn: opsConfigApi.get });
  const [holds, setHolds] = useState<HoldRules | null>(null);
  const [reports, setReports] = useState<ReportRules | null>(null);
  React.useEffect(() => { if (data) { setHolds(data.holds); setReports(data.reports); } }, [data]);

  const saveHolds = useMutation({
    mutationFn: () => opsConfigApi.save('holds', { ...holds!, reasons: holds!.reasons.map((r) => r.trim()).filter(Boolean) }),
    onSuccess: () => { toast.success('Saved'); void qc.invalidateQueries({ queryKey: ['ops-config'] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const saveReports = useMutation({
    mutationFn: () => opsConfigApi.save('reports', reports!),
    onSuccess: () => { toast.success('Saved'); void qc.invalidateQueries({ queryKey: ['ops-config'] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!holds || !reports || !can('settings.general')) return null;
  return (
    <div className="space-y-4">
      <section className="bg-white border rounded-lg p-4 space-y-3" data-testid="hold-rules">
        <div>
          <h2 className="font-semibold">Holding tables and services</h2>
          <p className="text-xs text-gray-500">A held table (or a service such as takeaway, delivery, Swiggy or Zomato) takes no orders until the hold is lifted.</p>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" data-testid="hold-tables-on" checked={holds.tables} onChange={(e) => setHolds({ ...holds, tables: e.target.checked })} /> Tables may be held</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" data-testid="hold-services-on" checked={holds.services} onChange={(e) => setHolds({ ...holds, services: e.target.checked })} /> Services may be held</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" data-testid="hold-reason-required" checked={holds.reasonRequired} onChange={(e) => setHolds({ ...holds, reasonRequired: e.target.checked })} /> A reason must be given</label>
        <label className="block text-sm"><span className="text-xs text-gray-500">A hold lifts itself after this many minutes (0 = it stays until somebody lifts it)</span>
          <Input type="number" min={0} max={1440} className="w-32" data-testid="hold-auto-minutes" value={holds.autoReleaseMinutes} onChange={(e) => setHolds({ ...holds, autoReleaseMinutes: parseInt(e.target.value, 10) || 0 })} /></label>
        <label className="block text-sm"><span className="text-xs text-gray-500">Quick reasons (one per line)</span>
          <textarea className="w-full border rounded px-3 py-2 text-sm" rows={4} data-testid="hold-reasons" value={holds.reasons.join('\n')} onChange={(e) => setHolds({ ...holds, reasons: e.target.value.split('\n') })} /></label>
        <Button size="sm" data-testid="hold-rules-save" loading={saveHolds.isPending} onClick={() => saveHolds.mutate()}>Save hold rules</Button>
      </section>

      <section className="bg-white border rounded-lg p-4 space-y-3">
        <div>
          <h2 className="font-semibold">Reports: when to look closer at a person</h2>
          <p className="text-xs text-gray-500">On "Discounts, voids and refunds by staff", a person whose discounts, free items, cancelled bills and money given back are this much of their sales is marked "Look at this".</p>
        </div>
        <label className="block text-sm"><span className="text-xs text-gray-500">Warning level (% of their sales)</span>
          <Input type="number" min={0} max={100} className="w-32" data-testid="risk-warn" value={reports.misuseWarnBps / 100} onChange={(e) => setReports({ misuseWarnBps: Math.round((parseFloat(e.target.value) || 0) * 100) })} /></label>
        <Button size="sm" data-testid="risk-save" loading={saveReports.isPending} onClick={() => saveReports.mutate()}>Save</Button>
      </section>
    </div>
  );
}
