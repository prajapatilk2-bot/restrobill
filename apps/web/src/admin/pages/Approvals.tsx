import React from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { approvalsApi } from '../../lib/api';
import { useAuthStore } from '../../lib/auth-store';
import { Button, Badge, Empty } from '../../components';

/** Requests from staff that wait for a manager. Also on the POS screen. */
export default function ApprovalsPage() {
  const qc = useQueryClient();
  const me = useAuthStore((s) => s.user);
  const q = useQuery({ queryKey: ['approvals'], queryFn: approvalsApi.list, refetchInterval: 3000 });
  const decide = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) => approvalsApi.decide(id, approve),
    onSuccess: (_d, v) => { toast.success(v.approve ? 'Approved' : 'Rejected'); void qc.invalidateQueries({ queryKey: ['approvals'] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const list = q.data ?? [];
  return (
    <div className="p-6 max-w-3xl space-y-4" data-testid="approvals-page">
      <h1 className="text-2xl font-bold text-gray-900">Approvals</h1>
      {list.length === 0 ? <Empty message="Nothing waiting." /> : (
        <div className="bg-white border rounded-xl divide-y">
          {list.map((a) => (
            <div key={a.id} className="p-4 flex flex-wrap items-center justify-between gap-2" data-testid="approval-row" data-status={a.status}>
              <div className="text-sm">
                <div className="font-medium">{a.summary}</div>
                <div className="text-gray-600">asked by {a.requestedByName} · “{a.reason}” · {new Date(a.createdAt).toLocaleTimeString('en-IN', { timeStyle: 'short' })}</div>
              </div>
              {a.status === 'pending' && a.requestedBy !== me?.id ? (
                <span className="flex gap-2">
                  <Button size="sm" onClick={() => decide.mutate({ id: a.id, approve: true })} data-testid="approve">Approve</Button>
                  <Button size="sm" variant="secondary" onClick={() => decide.mutate({ id: a.id, approve: false })} data-testid="reject">Reject</Button>
                </span>
              ) : (
                <Badge variant={a.status === 'approved' ? 'green' : a.status === 'rejected' ? 'red' : 'yellow'}>
                  {a.status}{a.decidedByName ? ` by ${a.decidedByName}` : ''}{a.usedAt ? ' · used' : ''}
                </Badge>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
