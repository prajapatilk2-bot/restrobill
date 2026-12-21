import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { failoverApi, setupApi } from '../../lib/api';
import { Spinner } from '../../components';

const mins = (s: number): string => (s < 90 ? `${s} seconds` : `${Math.round(s / 60)} minutes`);

/**
 * "Free or paid?" in plain words, with this restaurant's own numbers (how often and how long the shop PC could not reach
 * the cloud). Prices change, so the page links to the price pages instead of quoting numbers.
 */
export default function FreeOrPaidPage() {
  const info = useQuery({ queryKey: ['setup-info'], queryFn: setupApi.info });
  const stats = useQuery({ queryKey: ['outage-stats'], queryFn: failoverApi.stats, enabled: info.data?.role === 'cloud' });
  if (info.isLoading) return <div className="p-6"><Spinner /></div>;
  const s7 = stats.data?.last7; const s30 = stats.data?.last30;
  const advise = s7 && (s7.count >= 3 || s7.longestSeconds >= 60);

  return (
    <div className="p-6 max-w-3xl space-y-5" data-testid="free-or-paid">
      <h1 className="text-2xl font-bold text-gray-900">Free or paid?</h1>

      {info.data?.role === 'cloud' && (
        <section className={`rounded-xl border p-5 space-y-2 ${advise ? 'bg-amber-50 border-amber-200' : 'bg-white'}`} data-testid="outage-numbers">
          <h2 className="font-semibold text-lg">Your restaurant's numbers</h2>
          {!stats.data ? <Spinner /> : (
            <>
              <div className="text-sm">Last 7 days: the shop PC could not reach the cloud <b data-testid="outages-7">{s7!.count}</b> time(s), <b>{mins(s7!.totalSeconds)}</b> in total, the longest {mins(s7!.longestSeconds)}.</div>
              <div className="text-sm text-gray-600">Last 30 days: {s30!.count} time(s), {mins(s30!.totalSeconds)} in total.</div>
              {advise && <div className="text-sm font-semibold text-amber-900" data-testid="advise-paid">This is often enough to slow down service. A paid plan that never sleeps is worth it for you.</div>}
              <div className="text-xs text-gray-500">Counted by the shop PC (switched on and paired). Time when the PC itself was off is not counted.</div>
            </>
          )}
        </section>
      )}

      <section className="bg-white border rounded-xl p-5 space-y-2 text-sm text-gray-800">
        <h2 className="font-semibold text-lg">Pay for the small cloud plan that never sleeps when…</h2>
        <ul className="list-disc pl-5 space-y-1">
          <li>you take orders every day, or</li>
          <li>you have more than a few staff phones, or</li>
          <li>you have ever seen <b>"Cloud is waking up"</b> during service, or</li>
          <li>you lose more than a few minutes to it.</li>
        </ul>
        <p>The free plans are fine to <b>try</b> RestroBill. They sleep when nobody uses them and need up to about a minute to wake up. The shop PC keeps them awake while it is on, and takes over when they do not answer, so nothing is lost – but a slow wake-up in a rush is still a slow wake-up.</p>
        <p>The database (Neon): a paid plan is worth it when it keeps sleeping or reaches the free limits. The shop PC asks the cloud every few seconds while it is on, which keeps the database awake and uses its free hours faster.</p>
        <p>Current prices (they change, so look them up there):{' '}
          <a className="text-brand-700 underline" href="https://render.com/pricing" target="_blank" rel="noreferrer">Render pricing</a>{' · '}
          <a className="text-brand-700 underline" href="https://neon.tech/pricing" target="_blank" rel="noreferrer">Neon pricing</a>
        </p>
      </section>
    </div>
  );
}
