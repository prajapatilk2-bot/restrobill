import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { courseName, type Order } from '@restrobill/shared';
import { brandingApi, orders as ordersApi } from '../../lib/api';
import { useAuthStore } from '../../lib/auth-store';
import { Button, Input, Spinner } from '../../components';

/**
 * What this waiter has running right now, and a way to ask for a change.
 *
 * A waiter may not quietly take an item off an order the kitchen is already cooking. They send a request with a
 * reason; the billing counter does it (or a manager, depending on the owner's rule) and the kitchen gets a CANCEL KOT.
 */
export default function WaiterMyOrdersPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user } = useAuthStore();
  const [asking, setAsking] = useState<{ orderId: string; orderItemId?: string; name: string } | null>(null);
  const [reason, setReason] = useState('');

  const { data: orders = [], isLoading } = useQuery({
    queryKey: ['my-orders'],
    queryFn: () => ordersApi.list('placed', true),
    refetchInterval: 20_000,
  });
  const { data: branding } = useQuery({ queryKey: ['branding'], queryFn: brandingApi.get });
  const { data: myRequests = [] } = useQuery({
    queryKey: ['my-change-requests'],
    queryFn: () => ordersApi.changes(),
    refetchInterval: 20_000,
  });

  const ask = useMutation({
    mutationFn: () => ordersApi.requestChange(asking!.orderId, { orderItemId: asking!.orderItemId, kind: 'cancel', reason: reason.trim() }),
    onSuccess: () => {
      setAsking(null); setReason('');
      toast.success('Sent. The billing counter will see it.');
      void qc.invalidateQueries({ queryKey: ['my-change-requests'] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const mine = myRequests.filter((r) => r.requestedBy === user?.id);
  const reasons = branding?.kotRules.reasons ?? [];
  const canAsk = branding?.kotRules.waiterRequests !== false;

  if (isLoading) return <div className="flex items-center justify-center h-screen"><Spinner size={40} /></div>;

  return (
    <div className="min-h-screen bg-gray-50 pb-10">
      <header className="bg-white border-b px-4 py-3 flex items-center justify-between sticky top-0 z-10">
        <button onClick={() => navigate('/waiter')} className="text-brand-600 text-sm">← Tables</button>
        <span className="font-semibold">My running orders</span>
        <span className="w-12" />
      </header>

      <div className="p-4 space-y-3">
        {orders.length === 0 && <p className="text-gray-400 text-center py-10">You have no running orders.</p>}
        {orders.map((o: Order) => (
          <div key={o.id} className="bg-white border rounded-lg p-3 space-y-1" data-testid="my-order">
            <div className="flex justify-between items-center">
              <span className="font-medium">{o.tableName ?? 'Takeaway'}</span>
              <span className="text-xs text-gray-500">
                {new Date(o.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                {o.covers > 0 ? ` · ${o.covers} people` : ''}
              </span>
            </div>
            {o.items.filter((i) => !i.cancelledAt).map((i) => (
              <div key={i.id} className="flex justify-between items-center text-sm py-0.5">
                <span>
                  {i.priority && <span className="text-red-600">! </span>}
                  {i.quantity}× {i.menuItemName}
                  {i.course > 0 && <span className="ml-1 text-xs uppercase text-gray-400">{courseName(i.course)}</span>}
                </span>
                {canAsk && (
                  <button
                    className="text-xs text-blue-700 underline" data-testid={`ask-change-${i.id}`}
                    onClick={() => { setAsking({ orderId: o.id, orderItemId: i.id, name: i.menuItemName }); setReason(''); }}
                  >
                    Ask to change
                  </button>
                )}
              </div>
            ))}
          </div>
        ))}

        {mine.length > 0 && (
          <div className="bg-white border rounded-lg p-3 space-y-1" data-testid="my-requests">
            <h2 className="font-medium text-sm">What I asked for</h2>
            {mine.slice(0, 10).map((r) => (
              <div key={r.id} className="text-sm flex justify-between">
                <span>{r.itemName} — {r.reason}</span>
                <span className={r.status === 'done' ? 'text-green-700' : r.status === 'refused' ? 'text-red-700' : 'text-gray-500'}>
                  {r.status === 'pending' ? 'waiting' : r.status === 'done' ? 'done' : 'refused'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {asking && (
        <div className="fixed inset-0 bg-black/40 grid place-items-end z-30" onClick={() => setAsking(null)}>
          <div className="bg-white w-full rounded-t-2xl p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <h2 className="font-semibold">Ask to take off: {asking.name}</h2>
            {reasons.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {reasons.map((r) => (
                  <button
                    key={r} data-testid={`reason-${r}`} onClick={() => setReason(r)}
                    className={`px-2 py-1 text-xs rounded border ${reason === r ? 'bg-blue-600 text-white border-blue-600' : 'bg-white'}`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            )}
            <Input placeholder="Why?" value={reason} data-testid="ask-reason" onChange={(e) => setReason(e.target.value)} />
            <div className="flex gap-2">
              <Button className="flex-1" data-testid="ask-send" disabled={!reason.trim()} loading={ask.isPending} onClick={() => ask.mutate()}>Send the request</Button>
              <Button variant="ghost" onClick={() => setAsking(null)}>Close</Button>
            </div>
            <p className="text-xs text-gray-500">The kitchen may have started cooking. Somebody at the counter decides.</p>
          </div>
        </div>
      )}
    </div>
  );
}
