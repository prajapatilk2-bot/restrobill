import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { PERMISSIONS, canNeedApproval, type ApprovalRules, type Grants, type RoleInfo } from '@restrobill/shared';
import { accessApi } from '../../lib/api';
import { Button, Badge } from '../../components';

const GROUPS = [...new Set(PERMISSIONS.map((p) => p.group))];

/** Roles are templates: what each kind of staff may do, their limits, and which actions need a manager. */
export default function RolesPage() {
  const qc = useQueryClient();
  const roles = useQuery({ queryKey: ['roles'], queryFn: accessApi.roles });
  const [selected, setSelected] = useState<string>('role-cashier');
  const [draft, setDraft] = useState<{ name: string; grants: Grants; isWaiterDefault: boolean } | null>(null);
  const role = roles.data?.find((r) => r.id === selected);
  useEffect(() => { if (role) setDraft({ name: role.name, grants: role.grants, isWaiterDefault: role.isWaiterDefault }); }, [role?.id, roles.dataUpdatedAt]);

  const save = useMutation({
    mutationFn: () => accessApi.editRole(selected, draft!),
    onSuccess: () => { toast.success('Role saved'); void qc.invalidateQueries({ queryKey: ['roles'] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const add = useMutation({
    mutationFn: (name: string) => accessApi.addRole({ name, grants: {} }),
    onSuccess: (r) => { toast.success(`Role ${r.name} made`); setSelected(r.id); void qc.invalidateQueries({ queryKey: ['roles'] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => accessApi.removeRole(selected),
    onSuccess: () => { toast.success('Role removed'); setSelected('role-cashier'); void qc.invalidateQueries({ queryKey: ['roles'] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (roles.isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  if (roles.isError) return <div className="p-6 text-red-700">{(roles.error as Error).message}</div>;
  const owner = selected === 'role-owner';

  const setGrant = (key: string, patch: Partial<Grants[string]> | null): void => {
    if (!draft) return;
    const g = { ...draft.grants };
    if (patch === null) delete g[key]; else g[key] = { ...(g[key] ?? { allow: false }), ...patch };
    setDraft({ ...draft, grants: g });
  };

  return (
    <div className="p-6 max-w-5xl space-y-6">
      <h1 className="text-2xl font-bold text-gray-900">Roles and permissions</h1>
      <div className="flex flex-wrap gap-2 items-center">
        {roles.data!.map((r) => (
          <button key={r.id} onClick={() => setSelected(r.id)} data-testid={`role-${r.name}`}
            className={`px-3 py-1.5 rounded-lg text-sm border ${r.id === selected ? 'bg-brand-600 text-white border-brand-600' : 'bg-white'}`}>
            {r.name} <span className="opacity-70">({r.staffCount})</span>
          </button>
        ))}
        <Button size="sm" variant="secondary" data-testid="add-role" onClick={() => { const n = window.prompt('Name of the new role'); if (n) add.mutate(n); }}>+ New role</Button>
      </div>

      {role && draft && (
        <section className="bg-white border rounded-xl p-5 space-y-4" data-testid="role-editor">
          <div className="flex flex-wrap items-center gap-3">
            <input className="border rounded-lg px-3 py-2 font-semibold" value={draft.name} disabled={owner || role.isSystem}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })} aria-label="Role name" />
            {role.isSystem && <Badge variant="blue">Standard role</Badge>}
            {!owner && (
              <label className="text-sm flex items-center gap-2">
                <input type="checkbox" checked={draft.isWaiterDefault} onChange={(e) => setDraft({ ...draft, isWaiterDefault: e.target.checked })} />
                New people with this role are waiters
              </label>
            )}
          </div>
          {owner && <p className="text-sm text-gray-600">The Owner can always do everything. This can not be changed.</p>}
          {GROUPS.map((group) => (
            <div key={group}>
              <div className="font-semibold text-sm text-gray-700 mb-1">{group}</div>
              <div className="divide-y border rounded-lg">
                {PERMISSIONS.filter((p) => p.group === group).map((p) => {
                  const g = draft.grants[p.key];
                  const follows = ['waiter.app', 'order.take'].includes(p.key);
                  return (
                    <div key={p.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm" data-testid={`perm-${p.key}`}>
                      <label className="flex items-center gap-2">
                        <input type="checkbox" disabled={owner || follows || p.ready === false} checked={owner || !!g?.allow}
                          onChange={(e) => setGrant(p.key, e.target.checked ? { allow: true } : null)} aria-label={p.label} />
                        <span>{p.label}</span>
                        {p.ready === false && <Badge variant="gray">coming later</Badge>}
                        {follows && <span className="text-xs text-gray-500">follows the "Is a waiter" switch</span>}
                      </label>
                      {g?.allow && p.limits && !owner && (
                        <span className="flex gap-2 text-xs items-center">
                          {p.limits.includes('percent') && (
                            <label>max %<input className="ml-1 w-16 border rounded px-1 py-0.5" inputMode="decimal" aria-label={`${p.key} max percent`}
                              value={g.maxPercentBps != null ? String(g.maxPercentBps / 100) : ''}
                              onChange={(e) => setGrant(p.key, { maxPercentBps: e.target.value ? Math.round(parseFloat(e.target.value) * 100) : null })} /></label>
                          )}
                          {p.limits.includes('amount') && (
                            <label>max ₹<input className="ml-1 w-20 border rounded px-1 py-0.5" inputMode="decimal" aria-label={`${p.key} max amount`}
                              value={g.maxAmount != null ? String(g.maxAmount / 100) : ''}
                              onChange={(e) => setGrant(p.key, { maxAmount: e.target.value ? Math.round(parseFloat(e.target.value) * 100) : null })} /></label>
                          )}
                          <span className="text-gray-500">empty = no limit; above it a manager must approve</span>
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {!owner && (
            <div className="flex gap-2">
              <Button onClick={() => save.mutate()} loading={save.isPending} data-testid="save-role">Save role</Button>
              {!role.isSystem && <Button variant="secondary" onClick={() => remove.mutate()}>Remove role</Button>}
            </div>
          )}
        </section>
      )}

      <RulesEditor />
    </div>
  );
}

/** Which actions need a manager's PIN or an approval, and how long PINs are. */
function RulesEditor() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['approval-rules'], queryFn: accessApi.rules });
  const [rules, setRules] = useState<ApprovalRules>({});
  const [pinLength, setPinLength] = useState(6);
  useEffect(() => { if (q.data) { setRules(q.data.rules); setPinLength(q.data.pinLength); } }, [q.dataUpdatedAt]);
  const save = useMutation({
    mutationFn: () => accessApi.setRules({ rules, pinLength }),
    onSuccess: () => { toast.success('Rules saved'); void qc.invalidateQueries({ queryKey: ['approval-rules'] }); void qc.invalidateQueries({ queryKey: ['setup-info'] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const actions = useMemo(() => PERMISSIONS.filter((p) => p.ready !== false && canNeedApproval(p.key)), []);
  if (!q.data) return null;
  return (
    <section className="bg-white border rounded-xl p-5 space-y-3" data-testid="rules-editor">
      <h2 className="font-semibold text-lg">Approval rules</h2>
      <p className="text-sm text-gray-600">
        For each action: anybody allowed can just do it, or a manager must type their PIN on the same screen, or a manager must
        approve it from their own screen (Admin, Approvals). People who may approve do not need approval themselves.
        Going over a personal limit (like a discount above the limit) always needs a manager's PIN.
      </p>
      <div className="divide-y border rounded-lg max-h-96 overflow-y-auto">
        {actions.map((p) => (
          <div key={p.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
            <span>{p.label}</span>
            <span className="flex gap-2">
              <select className="border rounded px-2 py-1" value={rules[p.key]?.mode ?? 'none'} aria-label={`Rule ${p.key}`}
                onChange={(e) => {
                  const mode = e.target.value as 'none' | 'pin' | 'approval';
                  const next = { ...rules };
                  if (mode === 'none') delete next[p.key]; else next[p.key] = { mode, approver: next[p.key]?.approver ?? 'approval.give' };
                  setRules(next);
                }}>
                <option value="none">Just do it</option>
                <option value="pin">Needs a manager's PIN</option>
                <option value="approval">Needs approval from a manager</option>
              </select>
              {rules[p.key] && (
                <select className="border rounded px-2 py-1" value={rules[p.key].approver} aria-label={`Approver ${p.key}`}
                  onChange={(e) => setRules({ ...rules, [p.key]: { ...rules[p.key], approver: e.target.value } })}>
                  {PERMISSIONS.filter((x) => x.ready !== false).map((x) => <option key={x.key} value={x.key}>who can: {x.label}</option>)}
                </select>
              )}
            </span>
          </div>
        ))}
      </div>
      <label className="text-sm flex items-center gap-2">PIN length for new PINs
        <select className="border rounded px-2 py-1" value={pinLength} onChange={(e) => setPinLength(Number(e.target.value))} aria-label="PIN length">
          {[4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n} digits</option>)}
        </select>
        <span className="text-gray-500">(people with a shorter PIN are asked for a new one when they log in)</span>
      </label>
      <Button onClick={() => save.mutate()} loading={save.isPending} data-testid="save-rules">Save rules</Button>
    </section>
  );
}

export type { RoleInfo };
