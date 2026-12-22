import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { billing as billingApi, billingConfigApi, rupeesDisplay } from '../../lib/api';
import { Badge, Button, Spinner } from '../../components';
import { useCan } from '../../lib/permissions';
import { RefundModal } from './Billing';
import type { Bill } from '@restrobill/shared';

export default function BillsHistoryPage() {
  const qc = useQueryClient();
  const can = useCan();
  const [refunding, setRefunding] = useState<Bill | null>(null);
  const { data: bills = [], isLoading } = useQuery<Bill[]>({
    queryKey: ['bills-all'],
    queryFn: billingApi.listAll,
    refetchInterval: 30_000,
  });
  const { data: config } = useQuery({ queryKey: ['billing-config'], queryFn: billingConfigApi.get });

  if (isLoading) return <div className="flex items-center justify-center h-32"><Spinner /></div>;

  return (
    <div className="p-6 space-y-4">
      <h1 className="text-2xl font-bold text-gray-900">Bills History</h1>

      {bills.length === 0 && <p className="text-gray-400 text-center py-10">No bills yet.</p>}

      <div className="bg-white rounded-lg border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-gray-500 uppercase text-xs">
            <tr>
              {['Bill #', 'Table', 'Kind', 'Time', 'Total', 'Given back', 'Status', ''].map((h) => (
                <th key={h} className="px-4 py-2 text-left">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {bills.map((b: Bill) => (
              <tr key={b.id} className="hover:bg-gray-50">
                <td className="px-4 py-2 font-mono text-xs">{b.billNumber}</td>
                <td className="px-4 py-2">{b.tableName ?? '—'}</td>
                <td className="px-4 py-2 text-gray-500">
                  {config?.orderTypes.find((t) => t.id === b.orderType)?.name ?? b.orderType}
                  {b.nonTax && <Badge variant="yellow">no tax</Badge>}
                  {b.complimentary && <Badge variant="gray">free</Badge>}
                  {b.splitOf > 0 && <Badge variant="gray">split {b.splitPart}/{b.splitOf}</Badge>}
                </td>
                <td className="px-4 py-2 text-gray-500">
                  {new Date(b.createdAt).toLocaleString('en-IN', { timeStyle: 'short', dateStyle: 'short' })}
                </td>
                <td className="px-4 py-2 font-semibold">{rupeesDisplay(b.grandTotal)}</td>
                <td className="px-4 py-2 text-red-600" data-testid={`refunded-${b.billNumber}`}>
                  {b.refundedAmount > 0 ? `−${rupeesDisplay(b.refundedAmount)}` : '—'}
                </td>
                <td className="px-4 py-2">
                  <Badge variant={b.status === 'finalized' ? 'green' : b.status === 'void' ? 'red' : 'yellow'}>
                    {b.status}
                  </Badge>
                </td>
                <td className="px-4 py-2 text-right">
                  {can('bill.refund') && b.status === 'finalized' && b.grandTotal > b.refundedAmount
                    && b.payments.some((p) => p.status === 'confirmed') && (
                    <Button size="sm" variant="secondary" data-testid={`refund-${b.billNumber}`} onClick={() => setRefunding(b)}>
                      Give money back
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {refunding && (
        <RefundModal
          bill={refunding}
          config={config}
          onClose={() => setRefunding(null)}
          onDone={() => { setRefunding(null); void qc.invalidateQueries({ queryKey: ['bills-all'] }); }}
        />
      )}
    </div>
  );
}
