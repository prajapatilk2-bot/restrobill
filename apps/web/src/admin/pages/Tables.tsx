import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { tables as tablesApi } from '../../lib/api';
import { Button, Modal, Badge } from '../../components';

export default function TablesPage() {
  const qc = useQueryClient();
  const { data: tableList = [], isLoading } = useQuery({ queryKey: ['tables'], queryFn: tablesApi.list });
  const [creating, setCreating] = useState(false);
  const [bulkCount, setBulkCount] = useState(10);
  const [bulkMode, setBulkMode] = useState(false);
  const [form, setForm] = useState({ name: '', capacity: 4 });

  const create = useMutation({
    mutationFn: () => tablesApi.create(form.name, form.capacity),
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
            <div className="text-xs text-gray-500">Capacity: {t.capacity}</div>
            {t.status === 'free' && (
              <Button variant="danger" size="sm" onClick={() => del.mutate(t.id)}>Remove</Button>
            )}
          </div>
        ))}
      </div>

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
