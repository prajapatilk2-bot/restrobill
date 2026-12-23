import React from 'react';
import { useAuthStore } from '../lib/auth-store';
import { useCan } from '../lib/permissions';

/** Shows the screen only to people allowed to use it. The server checks every action again anyway. */
export function RequirePerm({ perm, what, children }: { perm: string; what: string; children: React.ReactNode }) {
  const can = useCan();
  const { user, logout } = useAuthStore();
  if (!user) return null; // still loading who is logged in
  if (can(perm)) return <>{children}</>;
  return (
    <div className="flex flex-col items-center justify-center h-screen gap-3 text-gray-700 p-6 text-center" data-testid="not-allowed">
      <div className="text-lg font-semibold">You are not allowed to use {what}.</div>
      <p className="text-sm text-gray-500">Ask the owner to change your role in Admin, Staff.</p>
      <button onClick={logout} className="text-sm text-brand-600 underline">Log out</button>
    </div>
  );
}
