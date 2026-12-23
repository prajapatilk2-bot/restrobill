import React, { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { PERMISSIONS, type Grants, type SalaryType, type StaffMember } from '@restrobill/shared';
import { accessApi, setupApi, staffApi } from '../../lib/api';
import { useCan } from '../../lib/permissions';
import { Button, Modal, Badge } from '../../components';

const rs = (p: number): string => `₹${(p / 100).toFixed(2)}`;
const toPaise = (v: string): number => Math.round(parseFloat(v || '0') * 100);
const SAL: Record<SalaryType, string> = { monthly: 'per month', daily: 'per day', hourly: 'per hour' };

export default function UsersPage() {
  const qc = useQueryClient();
  const can = useCan();
  const staff = useQuery({ queryKey: ['staff'], queryFn: staffApi.list });
  const roles = useQuery({ queryKey: ['roles'], queryFn: accessApi.roles });
  const info = useQuery({ queryKey: ['setup-info'], queryFn: setupApi.info });
  const requests = useQuery({ queryKey: ['salary-requests'], queryFn: staffApi.salaryRequests });
  const pinLength = info.data?.pinLength ?? 6;
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<StaffMember | null>(null);
  const [pinFor, setPinFor] = useState<StaffMember | null>(null);
  const [salaryFor, setSalaryFor] = useState<StaffMember | null>(null);
  const refresh = (): void => { void qc.invalidateQueries({ queryKey: ['staff'] }); void qc.invalidateQueries({ queryKey: ['salary-requests'] }); };

  const active = useMutation({
    mutationFn: ({ id, on }: { id: string; on: boolean }) => staffApi.setActive(id, on),
    onSuccess: (_d, v) => { refresh(); toast.success(v.on ? 'Activated' : 'Staff deactivated'); },
    onError: (e: Error) => toast.error(e.message),
  });
  const decide = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) => staffApi.decideSalary(id, approve),
    onSuccess: (_d, v) => { refresh(); toast.success(v.approve ? 'Salary change approved' : 'Salary change rejected'); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (staff.isLoading || roles.isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  if (staff.isError) return <div className="p-6 text-red-700">{(staff.error as Error).message}</div>;
  const list = staff.data ?? [];
  const showSalary = can('salary.view');
  const pending = (requests.data ?? []).filter((r) => r.status === 'pending');

  return (
    <div className="p-6 max-w-4xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Staff ({list.filter((s) => s.isActive).length})</h1>
        <Button onClick={() => setCreating(true)} data-testid="add-staff">+ Add Staff</Button>
      </div>

      {pending.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-2" data-testid="salary-requests">
          <div className="font-semibold text-amber-900">Salary changes waiting for approval</div>
          {pending.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-sm" data-testid="salary-request-row">
              <span>
                <b>{r.userName}</b>: {showSalary && r.oldAmount != null ? `${rs(r.oldAmount)} ${SAL[r.oldType!]} → ` : ''}<b>{rs(r.newAmount)} {SAL[r.newType]}</b>
                <span className="text-gray-600"> · asked by {r.requestedBy} · “{r.reason}”</span>
              </span>
              {can('salary.approve') && showSalary && (
                <span className="flex gap-2">
                  <Button size="sm" onClick={() => decide.mutate({ id: r.id, approve: true })} data-testid="approve-salary">Approve</Button>
                  <Button size="sm" variant="secondary" onClick={() => decide.mutate({ id: r.id, approve: false })}>Reject</Button>
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="bg-white rounded-xl border divide-y">
        {list.map((u) => (
          <div key={u.id} className="flex flex-wrap items-center justify-between gap-2 p-4" data-testid="staff-row" data-name={u.name}>
            <div className="space-y-0.5">
              <div>
                <span className="font-medium">{u.name}</span>
                <span className="ml-2"><Badge variant={u.roleId === 'role-owner' ? 'red' : u.isWaiter ? 'gray' : 'blue'}>{u.roleName}</Badge></span>
                {u.isWaiter && <span className="ml-1"><Badge variant="green">Waiter</Badge></span>}
                {Object.keys(u.overrides).length > 0 && <span className="ml-1"><Badge variant="yellow">Own exceptions</Badge></span>}
              </div>
              <div className="text-xs text-gray-500">
                {u.phone || 'no phone'}
                {showSalary && <span data-testid="salary"> · {u.salary ? `${rs(u.salary.amount)} ${SAL[u.salary.type]}` : 'no salary set'}</span>}
              </div>
            </div>
            <div className="flex items-center gap-1">
              {!u.isActive && <Badge variant="gray">Inactive</Badge>}
              {u.isActive && <Button variant="ghost" size="sm" onClick={() => setEditing(u)} data-testid="edit-staff">Edit</Button>}
              {u.isActive && <Button variant="ghost" size="sm" onClick={() => setPinFor(u)}>New PIN</Button>}
              {u.isActive && can('salary.request') && <Button variant="ghost" size="sm" onClick={() => setSalaryFor(u)} data-testid="change-salary">Salary</Button>}
              {u.roleId !== 'role-owner' && (
                <Button variant="ghost" size="sm" onClick={() => active.mutate({ id: u.id, on: !u.isActive })}>{u.isActive ? 'Deactivate' : 'Activate'}</Button>
              )}
            </div>
          </div>
        ))}
      </div>

      {creating && <StaffForm pinLength={pinLength} roles={roles.data ?? []} showSalary={showSalary} onClose={() => setCreating(false)} onDone={() => { setCreating(false); refresh(); }} />}
      {editing && <StaffForm pinLength={pinLength} roles={roles.data ?? []} showSalary={false} member={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); refresh(); }} />}
      {pinFor && <PinForm member={pinFor} pinLength={pinLength} onClose={() => setPinFor(null)} />}
      {salaryFor && <SalaryForm member={salaryFor} onClose={() => setSalaryFor(null)} onDone={() => { setSalaryFor(null); refresh(); }} />}
    </div>
  );
}

function StaffForm({ roles, member, pinLength, showSalary, onClose, onDone }: {
  roles: import('@restrobill/shared').RoleInfo[]; member?: StaffMember; pinLength: number; showSalary: boolean; onClose: () => void; onDone: () => void;
}) {
  const [f, setF] = useState({
    name: member?.name ?? '', phone: member?.phone ?? '', roleId: member?.roleId ?? roles.find((r) => r.id === 'role-waiter')?.id ?? roles[0]?.id ?? '',
    isWaiter: member?.isWaiter ?? true, staffCode: member?.staffCode ?? '', pin: '', salary: '', salaryType: 'monthly' as SalaryType,
  });
  const [overrides, setOverrides] = useState<Grants>(member?.overrides ?? {});
  const [showExceptions, setShowExceptions] = useState(false);
  const role = roles.find((r) => r.id === f.roleId);
  const pickRole = (id: string): void => {
    const r = roles.find((x) => x.id === id);
    setF((x) => ({ ...x, roleId: id, isWaiter: member ? x.isWaiter : r?.isWaiterDefault ?? x.isWaiter }));
  };

  const save = useMutation({
    mutationFn: () => member
      ? staffApi.update(member.id, { name: f.name, phone: f.phone, roleId: f.roleId, isWaiter: f.isWaiter, staffCode: f.staffCode, overrides })
      : staffApi.create({
        name: f.name, phone: f.phone, roleId: f.roleId, isWaiter: f.isWaiter, staffCode: f.staffCode, pin: f.pin, overrides,
        salary: showSalary && f.salary ? { amount: toPaise(f.salary), type: f.salaryType } : null,
      }),
    onSuccess: () => { toast.success(member ? 'Saved' : 'Staff created'); onDone(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const box = 'mt-1 w-full border rounded-lg px-3 py-2 text-sm';
  return (
    <Modal open onClose={onClose} title={member ? `Edit ${member.name}` : 'Add Staff Member'}>
      <div className="space-y-3">
        <label className="block text-sm font-medium text-gray-700">Name
          <input className={box} aria-label="Staff name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </label>
        <label className="block text-sm font-medium text-gray-700">Phone
          <input className={box} aria-label="Staff phone" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        </label>
        <label className="block text-sm font-medium text-gray-700">Short code on the kitchen ticket (optional)
          <input
            className={box} aria-label="Staff code" maxLength={4} placeholder="R1" value={f.staffCode}
            data-testid="staff-code"
            onChange={(e) => setF({ ...f, staffCode: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) })}
          />
          <span className="text-xs text-gray-500">Up to 4 letters or numbers. The kitchen sees this instead of the full name.</span>
        </label>
        <label className="block text-sm font-medium text-gray-700">Role
          <select className={box} aria-label="Staff role" value={f.roleId} onChange={(e) => pickRole(e.target.value)}>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
        <label className="flex items-center justify-between gap-3 bg-gray-50 rounded-lg p-3 text-sm">
          <span><b>Is a waiter</b><br /><span className="text-gray-600">ON: can use the waiter app and take orders. OFF: cannot.</span></span>
          <input type="checkbox" className="w-5 h-5" aria-label="Is a waiter" checked={f.isWaiter} onChange={(e) => setF({ ...f, isWaiter: e.target.checked })} />
        </label>
        {!member && (
          <label className="block text-sm font-medium text-gray-700">PIN ({pinLength} digits)
            <input type="password" inputMode="numeric" maxLength={pinLength} className={box} aria-label="Staff PIN" value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value })} />
          </label>
        )}
        {!member && showSalary && (
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-sm font-medium text-gray-700">Salary (₹)
              <input className={box} inputMode="decimal" aria-label="Salary" value={f.salary} onChange={(e) => setF({ ...f, salary: e.target.value })} />
            </label>
            <label className="block text-sm font-medium text-gray-700">Paid
              <select className={box} aria-label="Salary type" value={f.salaryType} onChange={(e) => setF({ ...f, salaryType: e.target.value as SalaryType })}>
                <option value="monthly">Monthly</option><option value="daily">Daily</option><option value="hourly">Hourly</option>
              </select>
            </label>
          </div>
        )}
        {role && role.id !== 'role-owner' && (
          <div className="border rounded-lg">
            <button type="button" className="w-full text-left text-sm p-3 font-medium" onClick={() => setShowExceptions((x) => !x)} data-testid="toggle-exceptions">
              {showExceptions ? '▾' : '▸'} Exceptions for this person ({Object.keys(overrides).length})
            </button>
            {showExceptions && <Exceptions role={role} value={overrides} onChange={setOverrides} />}
          </div>
        )}
        <Button className="w-full" onClick={() => save.mutate()} loading={save.isPending} data-testid="save-staff">{member ? 'Save' : 'Create'}</Button>
      </div>
    </Modal>
  );
}

/** Per person: allow or forbid something the role does not decide for them, with their own limit. */
function Exceptions({ role, value, onChange }: { role: import('@restrobill/shared').RoleInfo; value: Grants; onChange: (g: Grants) => void }) {
  const rows = useMemo(() => PERMISSIONS.filter((p) => p.ready !== false && !['waiter.app', 'order.take'].includes(p.key)), []);
  const state = (key: string): 'role' | 'allow' | 'deny' => (value[key] ? (value[key].allow ? 'allow' : 'deny') : 'role');
  const set = (key: string, s: 'role' | 'allow' | 'deny'): void => {
    const next = { ...value };
    if (s === 'role') delete next[key]; else next[key] = { ...(next[key] ?? {}), allow: s === 'allow' };
    onChange(next);
  };
  return (
    <div className="max-h-72 overflow-y-auto divide-y text-sm">
      {rows.map((p) => {
        const st = state(p.key);
        const fromRole = role.grants[p.key];
        return (
          <div key={p.key} className="p-2 space-y-1" data-testid={`exception-${p.key}`}>
            <div className="flex items-center justify-between gap-2">
              <span>{p.label} <span className="text-xs text-gray-500">(role: {fromRole?.allow ? 'yes' : 'no'})</span></span>
              <select className="border rounded px-2 py-1 text-xs" value={st} onChange={(e) => set(p.key, e.target.value as 'role' | 'allow' | 'deny')} aria-label={`Exception ${p.key}`}>
                <option value="role">As the role</option><option value="allow">Allow</option><option value="deny">Do not allow</option>
              </select>
            </div>
            {st === 'allow' && p.limits && (
              <div className="flex gap-2 text-xs">
                {p.limits.includes('percent') && (
                  <label>max %
                    <input className="ml-1 w-16 border rounded px-1" inputMode="decimal" aria-label={`Exception ${p.key} max percent`}
                      value={value[p.key]?.maxPercentBps != null ? String(value[p.key].maxPercentBps! / 100) : ''}
                      onChange={(e) => onChange({ ...value, [p.key]: { ...value[p.key], allow: true, maxPercentBps: e.target.value ? Math.round(parseFloat(e.target.value) * 100) : null } })} />
                  </label>
                )}
                {p.limits.includes('amount') && (
                  <label>max ₹
                    <input className="ml-1 w-20 border rounded px-1" inputMode="decimal" aria-label={`Exception ${p.key} max amount`}
                      value={value[p.key]?.maxAmount != null ? String(value[p.key].maxAmount! / 100) : ''}
                      onChange={(e) => onChange({ ...value, [p.key]: { ...value[p.key], allow: true, maxAmount: e.target.value ? toPaise(e.target.value) : null } })} />
                  </label>
                )}
                <span className="text-gray-500">empty = no limit</span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function PinForm({ member, pinLength, onClose }: { member: StaffMember; pinLength: number; onClose: () => void }) {
  const [pin, setPin] = useState('');
  const save = useMutation({
    mutationFn: () => staffApi.setPin(member.id, pin),
    onSuccess: () => { toast.success(`${member.name} has a new PIN`); onClose(); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Modal open onClose={onClose} title={`New PIN for ${member.name}`}>
      <div className="space-y-3">
        <input type="password" inputMode="numeric" maxLength={pinLength} className="w-full border rounded-lg px-3 py-2" aria-label="New PIN" placeholder={`${pinLength} digits`} value={pin} onChange={(e) => setPin(e.target.value)} />
        <Button className="w-full" onClick={() => save.mutate()} loading={save.isPending}>Save PIN</Button>
      </div>
    </Modal>
  );
}

function SalaryForm({ member, onClose, onDone }: { member: StaffMember; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(member.salary ? String(member.salary.amount / 100) : '');
  const [type, setType] = useState<SalaryType>(member.salary?.type ?? 'monthly');
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () => staffApi.requestSalary(member.id, { amount: toPaise(amount), type, reason }),
    onSuccess: () => { toast.success('Salary change sent for approval'); onDone(); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Modal open onClose={onClose} title={`Change the salary of ${member.name}`}>
      <div className="space-y-3">
        <p className="text-sm text-gray-600">A salary is never changed straight away. This sends a request; a person who may approve salaries decides.</p>
        <div className="grid grid-cols-2 gap-2">
          <input className="border rounded-lg px-3 py-2" inputMode="decimal" aria-label="New salary" placeholder="₹" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <select className="border rounded-lg px-3 py-2" aria-label="New salary type" value={type} onChange={(e) => setType(e.target.value as SalaryType)}>
            <option value="monthly">Monthly</option><option value="daily">Daily</option><option value="hourly">Hourly</option>
          </select>
        </div>
        <input className="w-full border rounded-lg px-3 py-2" aria-label="Reason for the salary change" placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        <Button className="w-full" onClick={() => save.mutate()} loading={save.isPending} data-testid="send-salary-request">Send for approval</Button>
      </div>
    </Modal>
  );
}
