import React from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { printing as printingApi } from '../../lib/api';
import { Badge, Button, Spinner } from '../../components';
import type { PrintJob } from '@restrobill/shared';

const TYPE_NAME: Record<string, string> = { kot: 'KOT', bill: 'Bill', test: 'Test page' };

export default function PrintQueuePage() {
  const qc = useQueryClient();

  const { data: jobs = [], isLoading } = useQuery<PrintJob[]>({
    queryKey: ['print-jobs'],
    queryFn: () => printingApi.listJobs(),
    refetchInterval: 5_000,
  });

  const refresh = () => { qc.invalidateQueries({ queryKey: ['print-jobs'] }); qc.invalidateQueries({ queryKey: ['print-health'] }); };

  const retry = useMutation({
    mutationFn: (id: string) => printingApi.retry(id),
    onSuccess: (j) => { refresh(); toast[(j as PrintJob).status === 'done' ? 'success' : 'error']((j as PrintJob).status === 'done' ? 'Printed' : 'Still not printed — see the reason in the list'); },
  });

  const inBrowser = useMutation({
    mutationFn: (id: string) => printingApi.toBrowser(id),
    onSuccess: (j) => { refresh(); window.open(`/print/${j.id}`, '_blank'); },
    onError: (e: Error) => toast.error(e.message),
  });

  const test = useMutation({
    mutationFn: () => printingApi.testPrint(),
    onSuccess: () => { toast.success('Test page sent'); refresh(); },
    onError: () => toast.error('Test print failed'),
  });

  if (isLoading) return <div className="flex items-center justify-center h-32"><Spinner /></div>;

  const status = (j: PrintJob): { text: string; variant: 'green' | 'red' | 'yellow' | 'blue' } => {
    if (j.status === 'done') return { text: 'Printed', variant: 'green' };
    if (j.waitingForBrowser) return { text: 'Waiting for the browser', variant: 'blue' };
    if (j.status === 'failed') return { text: 'Not printed — will retry', variant: 'red' };
    return { text: 'Printing…', variant: 'yellow' };
  };

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Print Queue</h1>
        <Button size="sm" variant="secondary" onClick={() => test.mutate()} disabled={test.isPending}>
          🖨️ Test Print
        </Button>
      </div>
      <p className="text-sm text-gray-500">Every ticket is saved here first. If a printer is off, the ticket waits and prints by itself when the printer is back.</p>

      {jobs.length === 0 && <p className="text-gray-400 text-center py-10">No print jobs.</p>}

      <div className="bg-white rounded-lg border overflow-hidden">
        <table className="w-full text-sm" data-testid="print-queue">
          <thead className="bg-gray-50 text-gray-500 uppercase text-xs">
            <tr>{['Ticket', 'Printer', 'Created', 'Status', 'Tries', 'Why it did not print', ''].map((h) => <th key={h} className="px-4 py-2 text-left">{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y">
            {jobs.map((j) => {
              const st = status(j);
              return (
                <tr key={j.id} className="hover:bg-gray-50" data-testid="print-job" data-status={j.status}>
                  <td className="px-4 py-2 font-medium">{TYPE_NAME[j.type] ?? j.type}</td>
                  <td className="px-4 py-2 text-gray-600">{j.label ?? '—'}</td>
                  <td className="px-4 py-2 text-gray-500 text-xs">{new Date(j.createdAt).toLocaleString('en-IN', { timeStyle: 'short', dateStyle: 'short' })}</td>
                  <td className="px-4 py-2"><Badge variant={st.variant === 'blue' ? 'gray' : st.variant}>{st.text}</Badge></td>
                  <td className="px-4 py-2 text-gray-500">{j.attempts}</td>
                  <td className="px-4 py-2 text-xs text-red-600 max-w-xs">{j.lastError ?? ''}</td>
                  <td className="px-4 py-2 space-x-2 whitespace-nowrap">
                    {j.status === 'failed' && <Button size="sm" variant="secondary" onClick={() => retry.mutate(j.id)}>Retry</Button>}
                    {j.waitingForBrowser && <a className="inline-block px-3 py-1 text-sm rounded bg-brand-500 text-white" target="_blank" rel="noreferrer" href={`/print/${j.id}`}>Print now</a>}
                    {j.status === 'failed' && j.type !== 'test' && <Button size="sm" variant="ghost" onClick={() => inBrowser.mutate(j.id)}>Print in browser instead</Button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
