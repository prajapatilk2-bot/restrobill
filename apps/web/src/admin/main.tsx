import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { FailoverBar } from '../components/FailoverBar';
import { BrowserRouter, Routes, Route, NavLink, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';
import '../lib/globals.css';
import { useAuthStore } from '../lib/auth-store';
import { wsClient } from '../lib/ws';
import { Spinner } from '../components';
import LoginPage from './pages/Login';
import DashboardPage from './pages/Dashboard';
import MenuPage from './pages/Menu';
import UsersPage from './pages/Users';
import SettingsPage from './pages/Settings';
import TablesPage from './pages/Tables';
import WhatsAppPage from './pages/WhatsApp';
import CloudSyncPage from './pages/CloudSync';
import WelcomePage from './pages/Welcome';
import SharePage from './pages/Share';
import SystemPage from './pages/System';
import StandbyPage from './pages/Standby';
import ConflictsPage from './pages/Conflicts';
import FreeOrPaidPage from './pages/FreeOrPaid';
import PrinterSetupPage from './pages/PrinterSetup';
import PrinterHelpPage from './pages/PrinterHelp';

const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 5000 } } });

function Layout() {
  const { user, logout } = useAuthStore();
  const links = [
    { to: '/admin/dashboard', label: '📊 Dashboard' },
    { to: '/admin/menu',      label: '🍽️ Menu' },
    { to: '/admin/tables',    label: '🪑 Tables' },
    { to: '/admin/users',     label: '👤 Staff' },
    { to: '/admin/settings',  label: '⚙️ Settings' },
    { to: '/admin/printers',  label: '🖨️ Printers' },
    { to: '/admin/whatsapp',  label: '💬 WhatsApp' },
    { to: '/admin/standby',   label: '🖥️ Shop PC' },
    { to: '/admin/conflicts', label: '⚖️ Conflicts' },
    { to: '/admin/plan',      label: '💡 Free or paid?' },
    { to: '/admin/system',    label: '🛠️ System' },
    { to: '/admin/cloud',     label: '☁️ Cloud Sync' },
  ];
  return (
    <div className="flex h-screen bg-gray-50">
      <nav className="w-52 bg-white border-r flex flex-col">
        <div className="p-4 border-b">
          <div className="font-bold text-brand-600 text-lg">RestroBill</div>
          <div className="text-xs text-gray-500 mt-0.5">{user?.name} · {user?.role}</div>
        </div>
        <div className="flex-1 p-2 space-y-0.5">
          {links.map((l) => (
            <NavLink
              key={l.to} to={l.to}
              className={({ isActive }) =>
                `flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition-colors ${isActive ? 'bg-brand-50 text-brand-700 font-medium' : 'text-gray-600 hover:bg-gray-100'}`
              }
            >{l.label}</NavLink>
          ))}
        </div>
        <div className="p-3 border-t space-y-1">
          <a href="/pos" className="block text-xs text-center text-brand-600 hover:underline py-1">→ POS Panel</a>
          <button onClick={logout} className="w-full text-xs text-gray-500 hover:text-red-600 py-1">Logout</button>
        </div>
      </nav>
      <main className="flex-1 overflow-auto">
        <Routes>
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="menu"      element={<MenuPage />} />
          <Route path="tables"    element={<TablesPage />} />
          <Route path="users"     element={<UsersPage />} />
          <Route path="settings"   element={<SettingsPage />} />
          <Route path="printers"  element={<PrinterSetupPage />} />
          <Route path="printer-help" element={<PrinterHelpPage />} />
          <Route path="whatsapp"  element={<WhatsAppPage />} />
          <Route path="system"    element={<SystemPage />} />
          <Route path="standby"   element={<StandbyPage />} />
          <Route path="conflicts" element={<ConflictsPage />} />
          <Route path="plan"      element={<FreeOrPaidPage />} />
          <Route path="cloud"     element={<CloudSyncPage />} />
          <Route path="*"         element={<Navigate to="dashboard" replace />} />
        </Routes>
      </main>
    </div>
  );
}

function App() {
  const { token, user, refresh, isLoading } = useAuthStore();

  useEffect(() => {
    refresh();
    wsClient.connect();
    return () => wsClient.disconnect();
  }, []);

  if (isLoading) {
    return <div className="flex items-center justify-center h-screen"><Spinner size={40} /></div>;
  }

  return (
    <BrowserRouter>
      <Toaster position="top-right" />
      <Routes>
        <Route path="/admin/welcome" element={<WelcomePage />} />
        <Route path="/admin/share" element={<SharePage />} />
        <Route path="/admin/login" element={!token ? <LoginPage /> : <Navigate to="/admin/dashboard" replace />} />
        <Route path="/admin/*"     element={token ? <Layout /> : <Navigate to="/admin/login" replace />} />
        <Route path="*"            element={<Navigate to="/admin/dashboard" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

createRoot(document.getElementById('root')!).render(
  <>
    <FailoverBar />
    <QueryClientProvider client={qc}><App /></QueryClientProvider>
  </>,
);
