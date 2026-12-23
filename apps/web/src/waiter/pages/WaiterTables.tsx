import React, { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { tables as tablesApi } from '../../lib/api';
import { useAuthStore } from '../../lib/auth-store';
import { wsClient } from '../../lib/ws';
import { Spinner, Badge } from '../../components';

export default function WaiterTablesPage() {
  const { user, logout } = useAuthStore();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const { data: tableList = [], isLoading } = useQuery({
    queryKey: ['tables'],
    queryFn: tablesApi.list,
    refetchInterval: 15_000,
  });

  useEffect(() => {
    const unsub = wsClient.on('table.status_changed', () => {
      void qc.invalidateQueries({ queryKey: ['tables'] });
    });
    return unsub;
  }, [qc]);

  if (isLoading) return <div className="flex items-center justify-center h-screen"><Spinner size={40} /></div>;

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-white border-b px-4 py-3 flex items-center justify-between sticky top-0 z-10">
        <span className="font-bold text-brand-600">RestroBill</span>
        <div className="flex items-center gap-3">
          <span className="text-sm text-gray-600">{user?.name}</span>
          <button onClick={logout} className="text-xs text-gray-400">Logout</button>
        </div>
      </header>

      <div className="p-4">
        <div className="flex items-center justify-between mb-4">
          <h1 className="text-lg font-semibold">Select Table</h1>
          <button className="text-sm text-brand-600 underline" data-testid="my-orders-link" onClick={() => navigate('/waiter/orders')}>
            My running orders
          </button>
        </div>
        <div className="grid grid-cols-3 gap-3">
          {tableList.map((t) => (
            <button
              key={t.id}
              onClick={() => navigate(`/waiter/order/${t.id}`)}
              disabled={t.status === 'cleaning' || !!t.hold}
              title={t.hold ? `On hold: ${t.hold.reason || 'no reason given'}` : undefined}
              className={`p-4 rounded-xl border text-center transition-all active:scale-95 ${
                t.hold
                  ? 'bg-gray-100 border-gray-300 text-gray-500 cursor-not-allowed'
                  : t.status === 'free'
                  ? 'bg-green-50 border-green-200 text-green-800'
                  : t.status === 'occupied'
                  ? 'bg-red-50 border-red-200 text-red-800'
                  : 'bg-gray-100 border-gray-200 text-gray-400 cursor-not-allowed'
              }`}
            >
              <div className="font-bold text-lg">{t.name}</div>
              <div className="text-xs mt-0.5 capitalize">{t.hold ? 'on hold' : t.status}</div>
              {t.hold && <div className="text-[10px] mt-0.5 leading-tight">{t.hold.reason}</div>}
            </button>
          ))}
        </div>

        {tableList.length === 0 && (
          <p className="text-gray-400 text-center mt-10">No tables. Ask admin to set up tables.</p>
        )}
      </div>
    </div>
  );
}
