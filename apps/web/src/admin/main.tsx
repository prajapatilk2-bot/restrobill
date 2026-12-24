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
import RolesPage from './pages/Roles';
import BillingSettingsPage from './pages/BillingSettings';
import BrandingPage from './pages/Branding';
import ReportsPage from './pages/Reports';
import ExpensesPage from './pages/Expenses';
import OffersPage from './pages/Offers';
import DayEndPage from './pages/DayEnd';
import ApprovalsPage from './pages/Approvals';
import AuditLogPage from './pages/AuditLog';
import { ApprovalPrompt, NewPinGate } from '../components/ApprovalPrompt';
import { useCan } from '../lib/permissions';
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
import InventoryPage from './pages/Inventory';
import AttendancePage from './pages/Attendance';
import AggregatorPage from './pages/Aggregator';

const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 5000 } } });

/** Any one of these shows the Reports link; each report still checks its own permission. */
const REPORT_PERMS = ['reports.sales', 'reports.menu', 'reports.staff', 'reports.gst', 'reports.expenses', 'reports.nonTax', 'reports.cashflow'];

function Layout() {
  const { user, logout } = useAuthStore();
  const can = useCan();
  // only what this person may use (the server checks every action again)
  const links = [
    { to: '/admin/dashboard', label: '📊 Dashboard',  perm: 'reports.dashboard' },
    { to: '/admin/menu',      label: '🍽️ Menu',       perm: 'menu.edit' },
    { to: '/admin/tables',    label: '🪑 Tables',     perm: 'table.manage' },
    { to: '/admin/billing',   label: '🧾 Billing rules', perm: 'settings.general' },
    { to: '/admin/branding',  label: '🎨 Bill design', perm: 'settings.general' },
    { to: '/admin/offers',    label: '🎁 Offers',     perm: 'offers.manage' },
    { to: '/admin/reports',    label: '📈 Reports',    perm: 'reports.any' },
    { to: '/admin/expenses',   label: '🧾 Expenses',   perm: 'expenses.add' },
    { to: '/admin/day-end',   label: '💰 Day\u2019s money', perm: 'reports.cashflow' },
    { to: '/admin/users',     label: '👤 Staff',      perm: 'staff.manage' },
    { to: '/admin/roles',     label: '🔐 Roles',      perm: 'roles.manage' },
    { to: '/admin/approvals', label: '✅ Approvals',  perm: 'approval.give' },
    { to: '/admin/audit',     label: '📜 Audit log',  perm: 'audit.view' },
    { to: '/admin/settings',  label: '⚙️ Settings',   perm: 'settings.general' },
    { to: '/admin/printers',  label: '🖨️ Printers',   perm: 'settings.printers' },
    { to: '/admin/whatsapp',  label: '💬 WhatsApp',   perm: 'whatsapp.manage' },
    { to: '/admin/standby',   label: '🖥️ Shop PC',    perm: 'settings.cloud' },
    { to: '/admin/conflicts', label: '⚖️ Conflicts',  perm: 'settings.cloud' },
    { to: '/admin/plan',      label: '💡 Free or paid?', perm: 'settings.cloud' },
    { to: '/admin/system',    label: '🛠️ System',     perm: 'settings.system' },
    { to: '/admin/cloud',     label: '☁️ Cloud Sync', perm: 'settings.cloud' },
    { to: '/admin/inventory', label: '📦 Inventory',  perm: 'inventory.view' },
    { to: '/admin/attendance', label: '⏱️ Attendance', perm: 'attendance.view' },
    { to: '/admin/aggregator', label: '📦 Aggregator', perm: 'aggregator.view' },
  ].filter((l) => (l.perm === 'reports.any' ? REPORT_PERMS.some((k) => can(k)) : can(l.perm)));
  if (!can('admin.open')) {
    return (
      <div className="flex flex-col items-center justify-center h-screen gap-3 text-gray-700" data-testid="not-allowed">
        <div className="text-lg font-semibold">You are not allowed to open Admin.</div>
        <a href="/waiter" className="text-brand-600 underline">Open the waiter app</a>
        <button onClick={logout} className="text-sm text-gray-500 underline">Log out</button>
      </div>
    );
  }
  return (
    <div className="flex h-screen bg-gray-50">
      <nav className="w-52 bg-white border-r flex flex-col">
        <div className="p-4 border-b">
          <div className="font-bold text-brand-600 text-lg">RestroBill</div>
          <div className="text-xs text-gray-500 mt-0.5">{user?.name} · {user?.roleName ?? user?.role}</div>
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
          <Route path="roles"     element={<RolesPage />} />
          <Route path="billing"   element={<BillingSettingsPage />} />
          <Route path="branding"  element={<BrandingPage />} />
          <Route path="offers"    element={<OffersPage />} />
          <Route path="day-end"   element={<DayEndPage />} />
          <Route path="reports"   element={<ReportsPage />} />
          <Route path="expenses"  element={<ExpensesPage />} />
          <Route path="approvals" element={<ApprovalsPage />} />
          <Route path="audit"     element={<AuditLogPage />} />
          <Route path="settings"   element={<SettingsPage />} />
          <Route path="printers"  element={<PrinterSetupPage />} />
          <Route path="printer-help" element={<PrinterHelpPage />} />
          <Route path="whatsapp"  element={<WhatsAppPage />} />
          <Route path="system"    element={<SystemPage />} />
          <Route path="standby"   element={<StandbyPage />} />
          <Route path="conflicts" element={<ConflictsPage />} />
          <Route path="plan"      element={<FreeOrPaidPage />} />
          <Route path="cloud"     element={<CloudSyncPage />} />
          <Route path="inventory" element={<InventoryPage />} />
          <Route path="attendance" element={<AttendancePage />} />
          <Route path="aggregator" element={<AggregatorPage />} />
          <Route path="*"         element={<Navigate to={links[0]?.to ?? 'dashboard'} replace />} />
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
    <ApprovalPrompt />
    <NewPinGate />
    <QueryClientProvider client={qc}><App /></QueryClientProvider>
  </>,
);
