import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { failoverApi, setupApi, type Conflict } from '../../lib/api';
import { Button, Spinner } from '../../components';

const KIND: Record<Conflict['kind'], string> = {
  edit: 'Changed on the shop PC',
  table: 'Table',
  differs: 'Different on both sides',
  duplicate: 'Same order on both sides',
};
/** Fields that are worth showing side by side (the rest is noise for a person). */
const SHOW = ['name', 'base_price', 'price', 'is_active', 'status', 'category_id', 'restaurant_name', 'address', 'phone', 'gstin', 'role', 'capacity', 'bill_number', 'grand_total'];
const label = (k: string): string => k.replace(/_/g, ' ');
const fmt = (k: string, v: unknown): string => (v === null || v === undefined ? '—' : /price|total/.test(k) && typeof v === 'number' ? `₹${(v / 100).toFixed(2)}` : String(v));

/**
 * Things that differ after an emergency are never merged silently. The owner sees both versions and chooses.
 * Orders, tickets, bills and payments are never overwritten: for those this screen only explains what happened.
 */
export default function ConflictsPage() {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ['setup-info'], queryFn: setupApi.info });
  const [all, setAll] = useState(false);
  const list = useQuery({ queryKey: ['conflicts', all], queryFn: () => failoverApi.conflicts(all), enabled: info.data?.role === 'cloud', refetchInterval: 10_000 });
  const resolve = useMutation({
    mutationFn: ({ id, choice }: { id: string; choice: 'pc' | 'cloud' }) => failoverApi.resolve(id, choice),
    onSuccess: (_d, v) => { toast.success(v.choice === 'pc' ? "The shop PC's version is used now" : "The cloud's version is kept"); qc.invalidateQueries({ queryKey: ['conflicts'] }); qc.invalidateQueries({ queryKey: ['conflict-count'] }); },
    onError: (e: Error) => toast.error(e.message, { duration: 8000 }),
  });

  if (info.isLoading) return <div className="p-6"><Spinner /></div>;
  if (info.data?.role !== 'cloud') {
    return <div className="p-6 max-w-2xl text-gray-700">Conflicts are settled on the cloud (open Admin on the cloud address).</div>;
  }

  return (
    <div className="p-6 max-w-4xl space-y-5" data-testid="conflicts-page">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Conflicts after an emergency</h1>
        <label className="text-sm flex items-center gap-2"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show settled ones too</label>
      </div>
      <p className="text-sm text-gray-600">
        While the cloud could not be reached, the shop PC kept working. Orders, tickets, bills and payments were simply added.
        Anything that was <b>changed</b> on both sides is listed here and was <b>not</b> merged: choose which version to keep.
      </p>
      {!list.data ? <Spinner /> : list.data.length === 0 ? (
        <div className="bg-green-50 border border-green-200 rounded-xl p-5 text-green-800" data-testid="no-conflicts">Nothing to settle. Everything from the shop PC was handed over cleanly.</div>
      ) : (
        <ul className="space-y-4">
          {list.data.map((c) => {
            const record = ['order', 'kot', 'bill', 'payment'].includes(c.entityType);
            const keys = [...new Set([...Object.keys(c.cloudDoc ?? {}), ...Object.keys(c.pcDoc ?? {})])].filter((k) => SHOW.includes(k));
            return (
              <li key={c.id} className="bg-white border rounded-xl p-5 space-y-3" data-testid="conflict-row" data-kind={c.kind}>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-amber-700">{KIND[c.kind]}</span>
                  <span className="text-xs text-gray-500">{new Date(c.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}{c.status !== 'open' ? ` · ${c.status.replace('_', ' ')}` : ''}</span>
                </div>
                <div className="text-sm text-gray-800">{c.summary}</div>
                {keys.length > 0 && (
                  <table className="w-full text-sm border rounded-lg overflow-hidden">
                    <thead className="bg-gray-50"><tr><th className="text-left p-2"></th><th className="text-left p-2">On the cloud</th><th className="text-left p-2">On the shop PC</th></tr></thead>
                    <tbody>
                      {keys.map((k) => {
                        const a = fmt(k, c.cloudDoc?.[k]); const b = fmt(k, c.pcDoc?.[k]);
                        return <tr key={k} className={a !== b ? 'bg-amber-50' : ''}><td className="p-2 text-gray-500">{label(k)}</td><td className="p-2" data-testid={`cloud-${k}`}>{a}</td><td className="p-2" data-testid={`pc-${k}`}>{b}</td></tr>;
                      })}
                    </tbody>
                  </table>
                )}
                {c.status === 'open' && (
                  <div className="flex flex-wrap gap-2">
                    {!record && c.pcDoc && <Button onClick={() => resolve.mutate({ id: c.id, choice: 'pc' })} loading={resolve.isPending} data-testid="use-pc">Use the shop PC's version</Button>}
                    <Button variant="secondary" onClick={() => resolve.mutate({ id: c.id, choice: 'cloud' })} loading={resolve.isPending} data-testid="keep-cloud">
                      {record ? 'I have looked at it' : "Keep the cloud's version"}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
