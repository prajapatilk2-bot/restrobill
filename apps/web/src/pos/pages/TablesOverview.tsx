import React, { useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { tables as tablesApi } from '../../lib/api';
import { Badge, Spinner } from '../../components';
import { wsClient } from '../../lib/ws';

export default function TablesOverviewPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();

  const { data: tableList = [], isLoading } = useQuery({
    queryKey: ['tables'],
    queryFn: tablesApi.list,
    refetchInterval: 10_000,
  });

  useEffect(() => {
    const unsub = wsClient.on('table.status_changed', () => {
      void qc.invalidateQueries({ queryKey: ['tables'] });
    });
    return unsub;
  }, [qc]);

  const release = useMutation({
    mutationFn: (tableId: string) => tablesApi.releaseTable(tableId),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['tables'] }); toast.success('Table released'); },
  });

  if (isLoading) return <div className="flex items-center justify-center h-32"><Spinner /></div>;

  const statusClass = (s: string) =>
    s === 'free' ? 'bg-green-50 border-green-200 hover:bg-green-100' :
    s === 'occupied' ? 'bg-red-50 border-red-200 hover:bg-red-100' :
    'bg-yellow-50 border-yellow-200 hover:bg-yellow-100';

  return (
    <div className="p-6 space-y-4">
      <h1 className="text-2xl font-bold text-gray-900">Tables</h1>

      <div className="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
        {tableList.map((t) => (
          <div
            key={t.id}
            className={`border rounded-xl p-4 cursor-pointer transition-colors ${statusClass(t.status)}`}
            onClick={() => navigate(`/pos/tables/${t.id}`)}
          >
            <div className="text-xl font-bold text-gray-800">{t.name}</div>
            <div className="mt-1">
              <Badge
                variant={t.status === 'free' ? 'green' : t.status === 'occupied' ? 'red' : 'yellow'}
              >
                {t.status}
              </Badge>
            </div>
            {t.status === 'cleaning' && (
              <button
                className="mt-2 text-xs text-brand-600 hover:underline"
                onClick={(e) => { e.stopPropagation(); release.mutate(t.id); }}
              >
                Mark Free
              </button>
            )}
          </div>
        ))}
      </div>

      {tableList.length === 0 && (
        <p className="text-gray-500 text-sm">No tables configured. Set them up in Admin → Tables.</p>
      )}
    </div>
  );
}
