import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { accessApi } from '../../lib/api';
import { Empty } from '../../components';

const show = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Who changed what, when, before and after, and why. Nobody can change or delete these lines. */
export default function AuditLogPage() {
  const [action, setAction] = useState('');
  const q = useQuery({ queryKey: ['audit', action], queryFn: () => accessApi.audit({ action }) });
  return (
    <div className="p-6 max-w-5xl space-y-4" data-testid="audit-page">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-gray-900">Audit log</h1>
        <select className="border rounded-lg px-3 py-2 text-sm" value={action} onChange={(e) => setAction(e.target.value)} aria-label="Filter the audit log">
          <option value="">Everything</option>
          <option value="bill.">Bills (discount, void)</option>
          <option value="staff.">Staff</option>
          <option value="salary.">Salary</option>
          <option value="role">Roles and rules</option>
          <option value="price.">Prices</option>
          <option value="approval.">Approvals</option>
          <option value="expense.">Expenses</option>
          <option value="table.">Tables and holds</option>
          <option value="service.">Service holds</option>
          <option value="report.">Reports downloaded</option>
          <option value="kot.">Kitchen requests</option>
          <option value="settings.">Settings</option>
        </select>
      </div>
      {q.isError && <p className="text-red-700">{(q.error as Error).message}</p>}
      {q.data && q.data.length === 0 && <Empty message="Nothing yet." />}
      {q.data && q.data.length > 0 && (
        <div className="bg-white border rounded-xl overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left"><tr><th className="p-2">When</th><th className="p-2">Who</th><th className="p-2">What</th><th className="p-2">Before → after</th><th className="p-2">Reason</th></tr></thead>
            <tbody className="divide-y">
              {q.data.map((e) => (
                <tr key={e.id} data-testid="audit-row" data-action={e.action}>
                  <td className="p-2 whitespace-nowrap">{new Date(e.at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}</td>
                  <td className="p-2">{e.userName}{e.approvedByName ? <span className="text-gray-500"> (approved by {e.approvedByName})</span> : null}</td>
                  <td className="p-2">{e.summary}</td>
                  <td className="p-2 font-mono text-xs break-all">{e.before || e.after ? `${show(e.before)} → ${show(e.after)}` : ''}</td>
                  <td className="p-2">{e.reason ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
