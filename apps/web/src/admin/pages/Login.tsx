import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useAuthStore } from '../../lib/auth-store';
import { Button, Input } from '../../components';
import { auth, setupApi } from '../../lib/api';

export default function LoginPage() {
  const navigate = useNavigate();
  const { login } = useAuthStore();
  const [users, setUsers] = useState<{ id: string; name: string; role: string; isActive?: boolean }[]>([]);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [pin, setPin] = useState('');
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [setupKey, setSetupKey] = useState('');
  const [needKey, setNeedKey] = useState(false);

  const loadUsers = async () => {
    try {
      // Public endpoint to list users (no auth needed for login UX)
      const res = await fetch('/api/auth/users', {
        headers: { 'Content-Type': 'application/json' },
      });
      setupApi.info().then((i) => setNeedKey(!!i.setupKeyRequired)).catch(() => undefined);
      if (res.ok) {
        const data = await res.json() as { id: string; name: string; role: string; isActive?: boolean }[];
        setUsers(data.filter(u => u.isActive ?? true));
        setLoaded(true);
      }
    } catch {
      // Fall back to manual entry
      setLoaded(true);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUserId || !pin) { toast.error('Select user and enter PIN'); return; }
    setLoading(true);
    try {
      const mustChangePin = await login(selectedUserId, pin, needKey ? setupKey : undefined);
      // an administrator who still has the default PIN goes to the first-run wizard (forced PIN change)
      const role = users.find((u) => u.id === selectedUserId)?.role;
      navigate(mustChangePin && role === 'admin' && location.pathname.startsWith('/admin') ? '/admin/welcome' : '/admin/dashboard');
    } catch (err) {
      toast.error((err as Error).message || 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-brand-50 to-orange-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl p-8 w-full max-w-sm">
        <div className="text-center mb-8">
          <div className="text-4xl mb-2">🍽️</div>
          <h1 className="text-2xl font-bold text-gray-900">RestroBill</h1>
          <p className="text-gray-500 text-sm mt-1">Staff Login</p>
        </div>

        {!loaded ? (
          <Button className="w-full" onClick={loadUsers}>Load Staff List</Button>
        ) : (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="text-sm font-medium text-gray-700 block mb-1">Select Staff</label>
              <select
                value={selectedUserId}
                onChange={(e) => setSelectedUserId(e.target.value)}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
              >
                <option value="">-- Select --</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>{u.name} ({u.role})</option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-sm font-medium text-gray-700 block mb-1">PIN</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 tracking-widest"
                placeholder="Enter PIN"
              />
            </div>

            {needKey && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3" data-testid="setup-key-box">
                <label className="text-sm font-medium text-gray-800 block mb-1">Setup key</label>
                <input
                  type="password" autoComplete="off" value={setupKey} onChange={(e) => setSetupKey(e.target.value)}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" placeholder="From Render: Environment, SETUP_KEY"
                  data-testid="setup-key"
                />
                <p className="text-xs text-gray-600 mt-1">Needed once, for the very first login on the cloud (while the PIN is still 0000).</p>
              </div>
            )}

            {/* PIN keypad for touch */}
            <div className="grid grid-cols-3 gap-2">
              {['1','2','3','4','5','6','7','8','9','','0','⌫'].map((k) => (
                <button key={k} type="button"
                  onClick={() => {
                    if (k === '⌫') setPin(p => p.slice(0, -1));
                    else if (k && pin.length < 8) setPin(p => p + k);
                  }}
                  className={`h-12 rounded-lg font-medium text-lg transition-colors ${k ? 'bg-gray-100 hover:bg-gray-200 active:bg-gray-300' : 'invisible'}`}
                >{k}</button>
              ))}
            </div>

            <Button type="submit" className="w-full" loading={loading}>Login</Button>
          </form>
        )}
      </div>
    </div>
  );
}
