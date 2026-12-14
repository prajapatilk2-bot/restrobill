import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { billing as billingApi, rupeesDisplay } from '../../lib/api';
import { Badge, Spinner } from '../../components';
import type { Bill } from '@restrobill/shared';

export default function BillsHistoryPage() {
  const { data: bills = [], isLoading } = useQuery<Bill[]>({
    queryKey: ['bills-all'],
    queryFn: billingApi.listAll,
    refetchInterval: 30_000,
  });

  if (isLoading) return <div className="flex items-center justify-center h-32"><Spinner /></div>;

  return (
    <div className="p-6 space-y-4">
      <h1 className="text-2xl font-bold text-gray-900">Bills History</h1>

      {bills.length === 0 && <p className="text-gray-400 text-center py-10">No bills yet.</p>}

      <div className="bg-white rounded-lg border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-gray-500 uppercase text-xs">
            <tr>
              {['Bill #', 'Table', 'Time', 'Total', 'Status'].map((h) => (
                <th key={h} className="px-4 py-2 text-left">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {bills.map((b: Bill) => (
              <tr key={b.id} className="hover:bg-gray-50">
                <td className="px-4 py-2 font-mono text-xs">{b.billNumber}</td>
                <td className="px-4 py-2">{b.tableName ?? 'Takeaway'}</td>
                <td className="px-4 py-2 text-gray-500">
                  {new Date(b.createdAt).toLocaleString('en-IN', { timeStyle: 'short', dateStyle: 'short' })}
                </td>
                <td className="px-4 py-2 font-semibold">{rupeesDisplay(b.grandTotal)}</td>
                <td className="px-4 py-2">
                  <Badge variant={b.status === 'finalized' ? 'green' : b.status === 'void' ? 'red' : 'yellow'}>
                    {b.status}
                  </Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
