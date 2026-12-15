import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { statusApi, billing, orders } from '../../lib/api';
import { StatusDot, Badge, Spinner } from '../../components';
import { wsClient } from '../../lib/ws';

export default function DashboardPage() {
  const qc = useQueryClient();
  const [wsConnected, setWsConnected] = useState(wsClient.connected);

  useEffect(() => {
    const unsub = wsClient.onConnection(setWsConnected);
    const unsubEvent = wsClient.on('*', () => {
      // Refetch on any event
      void qc.invalidateQueries();
    });
    return () => { unsub(); unsubEvent(); };
  }, [qc]);

  const { data: status, isLoading: sLoading } = useQuery({
    queryKey: ['status'],
    queryFn: statusApi.get,
    refetchInterval: 30_000,
  });

  // "Today" = since midnight on this computer's clock (the billing PC)
  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
  const { data: todayBills = [] } = useQuery({
    queryKey: ['bills', 'today', startOfToday.toISOString()],
    queryFn: () => billing.listSince(startOfToday.toISOString()),
    refetchInterval: 30_000,
  });

  const { data: activeOrders = [] } = useQuery({
    queryKey: ['orders', 'placed'],
    queryFn: () => orders.list('placed'),
    refetchInterval: 15_000,
  });

  // Voided bills never count. Money is "paid" only when the cashier has confirmed the payment.
  const liveBills = todayBills.filter((b) => b.status === 'finalized');
  const paidOf = (b: (typeof liveBills)[number]) =>
    Math.min(b.grandTotal, b.payments.filter((p) => p.status === 'confirmed').reduce((sum, p) => sum + p.amount, 0));
  const todayPaid = liveBills.reduce((sum, b) => sum + paidOf(b), 0);
  const todayUnpaid = liveBills.reduce((sum, b) => sum + (b.grandTotal - paidOf(b)), 0);
  const unpaidCount = liveBills.filter((b) => paidOf(b) < b.grandTotal).length;

  return (
    <div className="p-6 space-y-6">
      <h1 className="text-2xl font-bold text-gray-900">Dashboard</h1>

      {/* System status */}
      <div className="bg-white rounded-xl border p-4">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-semibold text-gray-800">System Status</h2>
          <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${wsConnected ? 'bg-green-100 text-green-700' : 'bg-yellow-100 text-yellow-700'}`}>
            WS {wsConnected ? 'Connected' : 'Reconnecting...'}
          </span>
        </div>
        {sLoading ? <Spinner /> : status && (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {(['server', 'database', 'printer', 'whatsapp', 'internet'] as const).map((key) => (
              <div key={key} className="flex items-center gap-2">
                <StatusDot level={status[key].level} />
                <div>
                  <div className="text-xs font-medium capitalize text-gray-700">{key}</div>
                  <div className="text-xs text-gray-500 truncate max-w-[100px]">{status[key].detail}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard testId="stat-paid" label="Paid today (money received)" value={`₹${(todayPaid / 100).toFixed(2)}`} color="green" />
        <StatCard testId="stat-unpaid" label={`Unpaid today (${unpaidCount} bill${unpaidCount === 1 ? '' : 's'} waiting for payment)`} value={`₹${(todayUnpaid / 100).toFixed(2)}`} color="red" />
        <StatCard testId="stat-bills" label="Bills Today" value={String(liveBills.length)} color="blue" />
        <StatCard testId="stat-orders" label="Open Orders" value={String(activeOrders.length)} color="orange" />
      </div>

      {/* Active orders */}
      <div className="bg-white rounded-xl border p-4">
        <h2 className="font-semibold text-gray-800 mb-3">Active Orders ({activeOrders.length})</h2>
        {activeOrders.length === 0 ? (
          <p className="text-sm text-gray-400">No active orders</p>
        ) : (
          <div className="space-y-2">
            {activeOrders.slice(0, 10).map((o) => (
              <div key={o.id} className="flex items-center justify-between py-2 border-b last:border-0">
                <div>
                  <span className="font-medium text-sm">{o.tableName ?? 'Takeaway'}</span>
                  <span className="text-gray-500 text-xs ml-2">· {o.waiterName}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gray-500">{o.items.filter(i => !i.cancelledAt).length} items</span>
                  <Badge variant="yellow">Active</Badge>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StatCard({ label, value, color, testId }: { label: string; value: string; color: string; testId?: string }) {
  const cls = {
    red:   'bg-red-50 border-red-200 text-red-700',
    green: 'bg-green-50 border-green-200 text-green-700',
    blue:  'bg-blue-50 border-blue-200 text-blue-700',
    orange:'bg-orange-50 border-orange-200 text-orange-700',
  }[color] ?? 'bg-gray-50 border-gray-200 text-gray-700';
  return (
    <div className={`rounded-xl border p-4 ${cls}`} data-testid={testId}>
      <div className="text-2xl font-bold">{value}</div>
      <div className="text-sm mt-1 opacity-80">{label}</div>
    </div>
  );
}
