import React from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { whatsapp } from '../../lib/api';
import type { WhatsAppQueueItem } from '@restrobill/shared';

function StatusBadge({ connected }: { connected: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-sm font-medium ${connected ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
      <span className={`w-2 h-2 rounded-full ${connected ? 'bg-green-500 animate-pulse' : 'bg-red-400'}`} />
      {connected ? 'Connected' : 'Disconnected'}
    </span>
  );
}

function QueueRow({ item }: { item: WhatsAppQueueItem }) {
  const statusColor = {
    queued:  'bg-yellow-100 text-yellow-800',
    sent:    'bg-green-100 text-green-800',
    failed:  'bg-red-100 text-red-800',
  }[item.status] ?? 'bg-gray-100 text-gray-800';

  return (
    <tr className="border-b last:border-0">
      <td className="py-2 pr-3 text-xs text-gray-500 font-mono">{item.id.slice(0, 8)}</td>
      <td className="py-2 pr-3 text-sm">{item.mobile}</td>
      <td className="py-2 pr-3 text-sm capitalize">{item.type}</td>
      <td className="py-2 pr-3">
        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${statusColor}`}>{item.status}</span>
      </td>
      <td className="py-2 pr-3 text-xs text-gray-500">{item.attempts}</td>
      <td className="py-2 text-xs text-red-600 max-w-xs truncate">{item.lastError ?? '-'}</td>
      <td className="py-2 pl-3 text-xs text-gray-500">{item.createdAt ? new Date(item.createdAt).toLocaleString('en-IN') : '-'}</td>
    </tr>
  );
}

export default function WhatsAppPage() {
  const qc = useQueryClient();

  const { data: statusData, isLoading: statusLoading } = useQuery({
    queryKey: ['wa-status'],
    queryFn: whatsapp.status,
    refetchInterval: 5000,
  });

  const { data: qrData, refetch: refetchQr } = useQuery({
    queryKey: ['wa-qr'],
    queryFn: whatsapp.qr,
    refetchInterval: statusData?.connected ? false : 10000,
    enabled: !statusData?.connected,
  });

  const { data: queue } = useQuery({
    queryKey: ['wa-queue'],
    queryFn: () => whatsapp.queue(100),
    refetchInterval: 10000,
  });

  const disconnectMutation = useMutation({
    mutationFn: whatsapp.disconnect,
    onSuccess: () => {
      toast.success('WhatsApp disconnected');
      qc.invalidateQueries({ queryKey: ['wa-status'] });
      qc.invalidateQueries({ queryKey: ['wa-qr'] });
    },
    onError: () => toast.error('Disconnect failed'),
  });

  const connected = statusData?.connected ?? false;

  return (
    <div className="p-6 max-w-3xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">WhatsApp</h1>
        {!statusLoading && <StatusBadge connected={connected} />}
      </div>

      {/* Connection panel */}
      <div className="bg-white border rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-semibold text-gray-800">Connection</h2>
            <p className="text-sm text-gray-500 mt-0.5">
              {connected
                ? 'WhatsApp is connected and ready to send bills.'
                : 'Scan the QR code with WhatsApp on your phone to connect.'}
            </p>
          </div>
          {connected && (
            <button
              onClick={() => disconnectMutation.mutate()}
              disabled={disconnectMutation.isPending}
              className="text-sm text-red-600 border border-red-200 rounded-lg px-3 py-1.5 hover:bg-red-50 disabled:opacity-50"
            >
              {disconnectMutation.isPending ? 'Disconnecting…' : 'Disconnect'}
            </button>
          )}
        </div>

        {!connected && (
          <div className="flex flex-col items-center gap-3">
            {qrData?.qrDataUrl ? (
              <>
                <img
                  src={qrData.qrDataUrl}
                  alt="WhatsApp QR Code"
                  className="w-56 h-56 border rounded-lg"
                />
                <p className="text-xs text-gray-400">QR code refreshes every 10 seconds</p>
              </>
            ) : (
              <div className="w-56 h-56 border rounded-lg flex items-center justify-center bg-gray-50 text-gray-400 text-sm">
                Waiting for QR…
              </div>
            )}
            <button
              onClick={() => refetchQr()}
              className="text-xs text-brand-600 hover:underline"
            >
              Refresh QR
            </button>
          </div>
        )}
      </div>

      {/* Message queue */}
      <div className="bg-white border rounded-xl p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-semibold text-gray-800">Message Queue</h2>
          <span className="text-xs text-gray-400">{queue?.length ?? 0} messages</span>
        </div>
        {!queue || queue.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-6">No messages yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="text-xs text-gray-500 border-b">
                  <th className="pb-2 pr-3">ID</th>
                  <th className="pb-2 pr-3">Mobile</th>
                  <th className="pb-2 pr-3">Type</th>
                  <th className="pb-2 pr-3">Status</th>
                  <th className="pb-2 pr-3">Tries</th>
                  <th className="pb-2">Error</th>
                  <th className="pb-2 pl-3">Queued</th>
                </tr>
              </thead>
              <tbody>
                {queue.map((item) => <QueueRow key={item.id} item={item} />)}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <p className="text-xs text-gray-400">
        Note: WhatsApp integration is for sending digital bills only. Bulk/marketing messages are not supported.
      </p>
    </div>
  );
}
