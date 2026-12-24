import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { FailoverBar } from '../components/FailoverBar';
import { ApprovalPrompt, NewPinGate } from '../components/ApprovalPrompt';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';
import '../lib/globals.css';
import { useAuthStore } from '../lib/auth-store';
import { wsClient } from '../lib/ws';
import { Spinner } from '../components';
import LoginPage from '../admin/pages/Login';
import { RequirePerm } from '../components/RequirePerm';
import WaiterTablesPage from './pages/WaiterTables';
import WaiterOrderPage from './pages/WaiterOrder';
import WaiterMyOrdersPage from './pages/WaiterMyOrders';
import AttendancePhonePage from './pages/AttendancePhone';

const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 5000 } } });

function App() {
  const { token, refresh, isLoading } = useAuthStore();
  useEffect(() => { refresh(); wsClient.connect(); return () => wsClient.disconnect(); }, []);
  if (isLoading) return <div className="flex items-center justify-center h-screen"><Spinner size={40} /></div>;
  return (
    <BrowserRouter>
      <Toaster position="top-center" />
      <Routes>
        <Route path="/waiter/login" element={!token ? <LoginPage /> : <Navigate to="/waiter" replace />} />
        <Route path="/waiter" element={token ? <RequirePerm perm="waiter.app" what="the waiter app"><WaiterTablesPage /></RequirePerm> : <Navigate to="/waiter/login" replace />} />
        <Route path="/waiter/order/:tableId" element={token ? <RequirePerm perm="waiter.app" what="the waiter app"><WaiterOrderPage /></RequirePerm> : <Navigate to="/waiter/login" replace />} />
        <Route path="/waiter/orders" element={token ? <RequirePerm perm="waiter.app" what="the waiter app"><WaiterMyOrdersPage /></RequirePerm> : <Navigate to="/waiter/login" replace />} />
        <Route path="/waiter/attendance" element={token ? <RequirePerm perm="waiter.app" what="the waiter app"><AttendancePhonePage /></RequirePerm> : <Navigate to="/waiter/login" replace />} />
        <Route path="*" element={<Navigate to="/waiter" replace />} />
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
