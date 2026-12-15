import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { auth as authApi } from '../../lib/api';
import { Button, Modal, Badge } from '../../components';
import type { UserRole } from '@restrobill/shared';

export default function UsersPage() {
  const qc = useQueryClient();
  const { data: users = [], isLoading } = useQuery({ queryKey: ['users'], queryFn: authApi.listUsers });
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', role: 'waiter' as UserRole, pin: '' });

  const create = useMutation({
    mutationFn: () => authApi.createUser(form.name, form.role, form.pin),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['users'] }); setCreating(false); toast.success('Staff created'); },
    onError: (e: Error) => toast.error(e.message),
  });

  const deactivate = useMutation({
    mutationFn: (id: string) => authApi.deactivateUser(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['users'] }); toast.success('Staff deactivated'); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;

  return (
    <div className="p-6 max-w-2xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Staff ({users.length})</h1>
        <Button onClick={() => setCreating(true)}>+ Add Staff</Button>
      </div>

      <div className="bg-white rounded-xl border divide-y">
        {users.map((u) => (
          <div key={u.id} className="flex items-center justify-between p-4">
            <div>
              <span className="font-medium">{u.name}</span>
              <span className="ml-2"><Badge variant={u.role === 'admin' ? 'red' : u.role === 'cashier' ? 'blue' : 'gray'}>{u.role}</Badge></span>
            </div>
            <div className="flex items-center gap-2">
              {u.isActive ? (
                <Badge variant="green">Active</Badge>
              ) : (
                <Badge variant="gray">Inactive</Badge>
              )}
              {u.isActive && u.role !== 'admin' && (
                <Button variant="ghost" size="sm" onClick={() => deactivate.mutate(u.id)}>Deactivate</Button>
              )}
            </div>
          </div>
        ))}
      </div>

      <Modal open={creating} onClose={() => setCreating(false)} title="Add Staff Member">
        <div className="space-y-4">
          <div>
            <label className="text-sm font-medium text-gray-700">Name</label>
            <input className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" aria-label="Staff name"
              value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
          </div>
          <div>
            <label className="text-sm font-medium text-gray-700">Role</label>
            <select className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" aria-label="Staff role"
              value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as UserRole }))}>
              <option value="admin">Admin</option>
              <option value="cashier">Cashier</option>
              <option value="waiter">Waiter</option>
            </select>
          </div>
          <div>
            <label className="text-sm font-medium text-gray-700">PIN (4–8 digits)</label>
            <input type="password" inputMode="numeric" maxLength={8} className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" aria-label="Staff PIN"
              value={form.pin} onChange={(e) => setForm((f) => ({ ...f, pin: e.target.value }))} />
          </div>
          <Button className="w-full" onClick={() => create.mutate()} loading={create.isPending}>Create</Button>
        </div>
      </Modal>
    </div>
  );
}
