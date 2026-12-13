import React from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { printing as printingApi } from '../../lib/api';
import { Badge, Button, Spinner } from '../../components';
import type { PrintJob } from '@restrobill/shared';

export default function PrintQueuePage() {
  const qc = useQueryClient();

  const { data: jobs = [], isLoading } = useQuery<PrintJob[]>({
    queryKey: ['print-jobs'],
    queryFn: () => printingApi.listJobs(),
    refetchInterval: 10_000,
  });

  const retry = useMutation({
    mutationFn: (id: string) => printingApi.retry(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['print-jobs'] }); toast.success('Retrying…'); },
  });

  const test = useMutation({
    mutationFn: () => printingApi.testPrint(),
    onSuccess: () => toast.success('Test print queued'),
    onError: () => toast.error('Test print failed'),
  });

  if (isLoading) return <div className="flex items-center justify-center h-32"><Spinner /></div>;

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Print Queue</h1>
        <Button size="sm" variant="secondary" onClick={() => test.mutate()} disabled={test.isPending}>
          🖨️ Test Print
        </Button>
      </div>

      {jobs.length === 0 && <p className="text-gray-400 text-center py-10">No print jobs.</p>}

      <div className="bg-white rounded-lg border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-gray-500 uppercase text-xs">
            <tr>
              {['Type', 'Created', 'Status', 'Attempts', 'Actions'].map((h) => (
                <th key={h} className="px-4 py-2 text-left">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {(jobs as PrintJob[]).map((j) => (
              <tr key={j.id} className="hover:bg-gray-50">
                <td className="px-4 py-2 font-medium">{j.type}</td>
                <td className="px-4 py-2 text-gray-500 text-xs">
                  {new Date(j.createdAt).toLocaleString('en-IN', { timeStyle: 'short', dateStyle: 'short' })}
                </td>
                <td className="px-4 py-2">
                  <Badge variant={j.status === 'done' ? 'green' : j.status === 'failed' ? 'red' : 'yellow'}>
                    {j.status}
                  </Badge>
                </td>
                <td className="px-4 py-2 text-gray-500">{j.attempts}</td>
                <td className="px-4 py-2">
                  {j.status === 'failed' && (
                    <Button size="sm" variant="secondary" onClick={() => retry.mutate(j.id)}>Retry</Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
