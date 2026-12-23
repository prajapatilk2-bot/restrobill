import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { FailoverBar } from '../components/FailoverBar';
import { ApprovalPrompt, NewPinGate } from '../components/ApprovalPrompt';
import { BrowserRouter, Routes, Route, NavLink, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';
import '../lib/globals.css';
import { useAuthStore } from '../lib/auth-store';
import { wsClient } from '../lib/ws';
import { Spinner } from '../components';
import LoginPage from '../admin/pages/Login';
import { RequirePerm } from '../components/RequirePerm';
import TablesOverviewPage from './pages/TablesOverview';
import BillingPage from './pages/Billing';
import BillsHistoryPage from './pages/BillsHistory';
import PrintQueuePage from './pages/PrintQueue';
import ChangeRequestsPage from './pages/ChangeRequests';
import PosExpensesPage from './pages/Expenses';
import { PrintBanner, useAutoBrowserPrint } from '../lib/browser-print';

const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 5000 } } });

function Layout() {
  const { user, logout } = useAuthStore();
  useAutoBrowserPrint();
  return (
    <div className="flex h-screen bg-gray-50">
      <nav className="w-48 bg-white border-r flex flex-col">
        <div className="p-4 border-b">
          <div className="font-bold text-brand-600">RestroBill POS</div>
          <div className="text-xs text-gray-500 mt-0.5">{user?.name}</div>
        </div>
        <div className="flex-1 p-2 space-y-0.5">
          {[
            { to: '/pos/tables', label: '🪑 Tables' },
            { to: '/pos/bills',  label: '🧾 Bills' },
            { to: '/pos/requests', label: '🙋 Waiter requests' },
            { to: '/pos/expenses', label: '💸 Expenses' },
            { to: '/pos/print',  label: '🖨️ Print Queue' },
          ].map((l) => (
            <NavLink key={l.to} to={l.to}
              className={({ isActive }) => `flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition-colors ${isActive ? 'bg-brand-50 text-brand-700 font-medium' : 'text-gray-600 hover:bg-gray-100'}`}
            >{l.label}</NavLink>
          ))}
        </div>
        <div className="p-3 border-t">
          <a href="/admin" className="block text-xs text-center text-brand-600 hover:underline py-1">→ Admin</a>
          <button onClick={logout} className="w-full text-xs text-gray-500 hover:text-red-600 py-1">Logout</button>
        </div>
      </nav>
      <main className="flex-1 overflow-auto">
        <PrintBanner />
        <Routes>
          <Route path="tables"       element={<TablesOverviewPage />} />
          <Route path="tables/:id"   element={<BillingPage />} />
          <Route path="bills"        element={<BillsHistoryPage />} />
          <Route path="requests"     element={<ChangeRequestsPage />} />
          <Route path="expenses"     element={<PosExpensesPage />} />
          <Route path="print"        element={<PrintQueuePage />} />
          <Route path="*"            element={<Navigate to="tables" replace />} />
        </Routes>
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
      <Toaster position="top-right" />
      <Routes>
        <Route path="/pos/login" element={!token ? <LoginPage /> : <Navigate to="/pos/tables" replace />} />
        <Route path="/pos/*"     element={token ? <RequirePerm perm="pos.open" what="the POS screen"><Layout /></RequirePerm> : <Navigate to="/pos/login" replace />} />
        <Route path="*"          element={<Navigate to="/pos/tables" replace />} />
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
