import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { orders as ordersApi, brandingApi } from '../../lib/api';
import { Button, Input, Spinner } from '../../components';
import { useCan } from '../../lib/permissions';

/**
 * What the waiters have asked for: an item to come off an order the kitchen already has, or a note for the kitchen.
 *
 * Taking the item off is a separate, deliberate step (the person doing it needs the permission and gives a reason), so
 * the kitchen always gets a CANCEL KOT with a reason on it.
 */
export default function ChangeRequestsPage() {
  const qc = useQueryClient();
  const can = useCan();
  const [note, setNote] = useState<Record<string, string>>({});
  const [showDone, setShowDone] = useState(false);

  const { data: requests = [], isLoading } = useQuery({
    queryKey: ['change-requests', showDone],
    queryFn: () => ordersApi.changes(showDone ? undefined : 'pending'),
    refetchInterval: 15_000,
  });
  const { data: branding } = useQuery({ queryKey: ['branding'], queryFn: brandingApi.get });

  const decide = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'done' | 'refused' }) => ordersApi.decideChange(id, decision, note[id]),
    onSuccess: () => { toast.success('Answered'); void qc.invalidateQueries({ queryKey: ['change-requests'] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const takeOff = useMutation({
    mutationFn: async (r: { id: string; orderId: string; orderItemId: string | null; reason: string }) => {
      if (!r.orderItemId) throw new Error('This request does not name one item, so take it off from the table screen.');
      await ordersApi.cancelItems(r.orderId, [r.orderItemId], r.reason);
      return ordersApi.decideChange(r.id, 'done', 'Taken off the order');
    },
    onSuccess: () => {
      toast.success('Taken off. A CANCEL KOT has gone to the kitchen.');
      void qc.invalidateQueries({ queryKey: ['change-requests'] });
      void qc.invalidateQueries({ queryKey: ['orders'] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="p-6"><Spinner /></div>;

  return (
    <div className="p-6 max-w-3xl space-y-4">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-xl font-bold">Requests from waiters</h1>
          <p className="text-sm text-gray-500">
            {branding?.kotRules.policy === 'manager'
              ? 'Your rule says a manager\u2019s PIN is needed to take an item off, so you will be asked for one.'
              : 'Take the item off here, or refuse the request and say why.'}
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={showDone} data-testid="show-answered" onChange={(e) => setShowDone(e.target.checked)} />
          <span>Show answered ones</span>
        </label>
      </div>

      {requests.length === 0 && <p className="text-gray-400 py-10 text-center" data-testid="no-requests">Nothing waiting.</p>}

      {requests.map((r) => (
        <div key={r.id} className="bg-white border rounded-lg p-4 space-y-2" data-testid="change-request">
          <div className="flex justify-between items-start gap-3">
            <div>
              <div className="font-medium">{r.itemName}{r.tableName ? ` · ${r.tableName}` : ''}</div>
              <div className="text-sm text-gray-600">Reason: {r.reason}</div>
              {r.note && <div className="text-sm text-gray-600">Note: {r.note}</div>}
              <div className="text-xs text-gray-400">
                {r.requestedByName} · {new Date(r.createdAt).toLocaleString('en-IN')}
                {r.status !== 'pending' && ` · ${r.status === 'done' ? 'done' : 'refused'}`}
              </div>
            </div>
            {r.status === 'pending' && (
              <div className="flex flex-col gap-2 items-end">
                {r.kind === 'cancel' && can('order.cancelItem') && (
                  <Button size="sm" variant="danger" data-testid={`take-off-${r.id}`} loading={takeOff.isPending} onClick={() => takeOff.mutate(r)}>
                    Take it off
                  </Button>
                )}
                <Button size="sm" variant="secondary" data-testid={`mark-done-${r.id}`} onClick={() => decide.mutate({ id: r.id, decision: 'done' })}>
                  Already handled
                </Button>
                <Button size="sm" variant="ghost" data-testid={`refuse-${r.id}`} onClick={() => decide.mutate({ id: r.id, decision: 'refused' })}>
                  Refuse
                </Button>
              </div>
            )}
          </div>
          {r.status === 'pending' && (
            <Input
              placeholder="A line back to the waiter (optional)" value={note[r.id] ?? ''}
              onChange={(e) => setNote({ ...note, [r.id]: e.target.value })}
            />
          )}
          {r.decisionNote && <div className="text-sm text-gray-600">Answer: {r.decisionNote}</div>}
        </div>
      ))}
    </div>
  );
}
