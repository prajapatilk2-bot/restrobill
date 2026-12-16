import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { setupApi } from '../../lib/api';
import { Spinner } from '../../components';
import { ShareBlock } from './Welcome';

/** Public page (no login): the staff link and QR code. Opened by the "Kitchen / Waiter link" shortcut. */
export default function SharePage() {
  const { data, isLoading } = useQuery({ queryKey: ['setup-info'], queryFn: setupApi.info });
  if (isLoading || !data) return <div className="flex items-center justify-center h-screen"><Spinner size={40} /></div>;
  return (
    <div className="min-h-screen bg-gradient-to-br from-brand-50 to-orange-50 p-4 flex items-center justify-center">
      <div className="bg-white rounded-2xl shadow-xl p-8 w-full max-w-2xl space-y-4">
        <h1 className="text-2xl font-bold">{data.restaurantName} – staff link</h1>
        <ShareBlock info={data} />
      </div>
    </div>
  );
}
