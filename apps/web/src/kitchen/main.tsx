import React, { useEffect } from 'react';
import { courseName, kotLabel } from '@restrobill/shared';
import { createRoot } from 'react-dom/client';
import { FailoverBar } from '../components/FailoverBar';
import { ApprovalPrompt, NewPinGate } from '../components/ApprovalPrompt';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';
import '../lib/globals.css';
import { useAuthStore } from '../lib/auth-store';
import { wsClient } from '../lib/ws';
import { kots as kotsApi } from '../lib/api';
import { Spinner } from '../components';
import LoginPage from '../admin/pages/Login';
import { RequirePerm } from '../components/RequirePerm';
import { PrintBanner, useAutoBrowserPrint } from '../lib/browser-print';
import type { KotTicket } from '@restrobill/shared';

const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 2000 } } });

function minutesAgo(iso: string): number {
  return Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
}

function KotCard({ k, onReady, busy }: { k: KotTicket; onReady: () => void; busy: boolean }) {
  const mins = minutesAgo(k.createdAt);
  return (
    <div
      data-testid="kitchen-card"
      data-kot={k.kotNumber}
      data-kind={k.isCancel ? 'cancel' : k.isUpdate ? 'update' : 'new'}
      className={`rounded-xl border-2 p-4 bg-white shadow-sm flex flex-col ${k.isCancel ? 'border-red-500 bg-red-50' : k.isUpdate ? 'border-blue-500 bg-blue-50' : mins >= 15 ? 'border-amber-400' : 'border-gray-200'}`}
    >
      <div className="flex items-start justify-between">
        <div>
          <div className="text-2xl font-extrabold">KOT #{kotLabel(k)}</div>
          <div className="text-lg font-semibold">
            {k.tableName ?? 'TAKEAWAY'}
            {k.covers > 0 && <span className="text-sm font-normal text-gray-600"> · {k.covers} people</span>}
          </div>
        </div>
        <div className="text-right text-sm text-gray-500">
          <div>{new Date(k.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
          <div>{mins} min ago</div>
          <div>{k.waiterCode ? `${k.waiterCode} · ` : ''}{k.waiterName}</div>
        </div>
      </div>
      {k.isCancel && <div className="mt-2 text-red-700 font-bold uppercase tracking-wide" data-testid="kitchen-cancelled">⛔ Cancelled — do NOT make</div>}
      {k.isUpdate && !k.isCancel && <div className="mt-2 text-blue-700 font-bold uppercase tracking-wide" data-testid="kitchen-updated">➕ Updated — these items are extra</div>}
      {k.reason && <div className="mt-1 text-sm font-medium text-gray-700" data-testid="kitchen-reason">Reason: {k.reason}</div>}
      <ul className="mt-3 space-y-1 flex-1">
        {[...k.items].sort((a, b) => Number(b.priority) - Number(a.priority) || (a.course || 9) - (b.course || 9)).map((i) => (
          <li key={i.id} className={k.isCancel ? 'line-through text-red-700' : ''}>
            <span className="text-xl font-bold">
              {i.priority && <span className="text-red-600" title="Urgent">! </span>}
              {i.quantity}× {i.itemName}{i.variantName ? ` (${i.variantName})` : ''}
            </span>
            {i.course > 0 && <span className="ml-2 text-xs uppercase text-gray-500">{courseName(i.course)}</span>}
            {i.instructions && <div className="text-sm text-gray-600">› {i.instructions}</div>}
            {i.addons.map((a, n) => <div key={n} className="text-sm text-gray-600">+ {a.qty}× {a.name}</div>)}
          </li>
        ))}
      </ul>
      <button
        data-testid="kitchen-ready"
        disabled={busy}
        onClick={onReady}
        className="mt-4 w-full py-3 rounded-lg bg-green-600 hover:bg-green-700 text-white text-lg font-bold disabled:opacity-50"
      >
        {k.isCancel ? 'OK, seen' : '✓ Ready'}
      </button>
    </div>
  );
}

function KitchenDisplay() {
  const { user, logout } = useAuthStore();
  const client = useQueryClient();
  useAutoBrowserPrint();

  const { data = [], isLoading } = useQuery({ queryKey: ['kitchen-open'], queryFn: kotsApi.listOpen, refetchInterval: 5000 });

  useEffect(() => {
    const refresh = () => { void client.invalidateQueries({ queryKey: ['kitchen-open'] }); };
    const offs = ['kot.created', 'kot.ready'].map((n) => wsClient.on(n, refresh));
    return () => offs.forEach((o) => o());
  }, [client]);

  const ready = useMutation({
    mutationFn: (id: string) => kotsApi.markReady(id),
    onSuccess: () => client.invalidateQueries({ queryKey: ['kitchen-open'] }),
  });

  return (
    <div className="min-h-screen bg-gray-100">
      <header className="bg-gray-900 text-white px-5 py-3 flex items-center justify-between">
        <h1 className="text-xl font-bold">🍳 Kitchen <span className="text-gray-400 text-base font-normal">· {data.length} open</span></h1>
        <div className="text-sm text-gray-300 flex items-center gap-4">
          <span>{user?.name}</span>
          <button onClick={logout} className="hover:text-white">Logout</button>
        </div>
      </header>
      <PrintBanner />
      <main className="p-4">
        {isLoading ? <div className="flex justify-center py-20"><Spinner size={40} /></div> : data.length === 0 ? (
          <p data-testid="kitchen-empty" className="text-center text-gray-400 text-xl py-24">No open tickets. New orders appear here by themselves.</p>
        ) : (
          <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {data.map((k) => <KotCard key={k.id} k={k} busy={ready.isPending} onReady={() => ready.mutate(k.id)} />)}
          </div>
        )}
      </main>
    </div>
  );
}

function App() {
  const { token, refresh, isLoading } = useAuthStore();
  useEffect(() => { refresh(); wsClient.connect(); return () => wsClient.disconnect(); }, []);
  if (isLoading) return <div className="flex items-center justify-center h-screen"><Spinner size={40} /></div>;
  return (
    <BrowserRouter>
      <Toaster position="top-center" />
      <Routes>
        <Route path="/kitchen/login" element={!token ? <LoginPage /> : <Navigate to="/kitchen" replace />} />
        <Route path="/kitchen" element={token ? <RequirePerm perm="kitchen.app" what="the kitchen screen"><KitchenDisplay /></RequirePerm> : <Navigate to="/kitchen/login" replace />} />
        <Route path="*" element={<Navigate to="/kitchen" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

createRoot(document.getElementById('root')!).render(
  <>
    <FailoverBar />
    <ApprovalPrompt />
    <NewPinGate />
    <QueryClientProvider client={qc}><App /></QueryClientProvider>
  </>,
);
