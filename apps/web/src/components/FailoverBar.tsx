import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { failover, autoScreen, type FailoverState } from '../lib/failover';
import { flushQueue } from '../lib/order-queue';

let started = false;

/**
 * On every screen: the status light, the "Cloud is waking up" and EMERGENCY MODE bars, the buttons to move between the
 * cloud and the shop PC, and how many orders are still waiting on this phone.
 */
export function FailoverBar() {
  const [s, setS] = useState<FailoverState>(failover.state);
  useEffect(() => {
    const off = failover.subscribe(setS);
    if (!started) { started = true; void failover.start(); }
    return () => { off(); };
  }, []);

  if (s.mode === 'starting' || s.mode === 'local-only') return null;

  const useLocal = async () => {
    const ok = await failover.moveToLocal();
    if (!ok) toast.error('The shop PC address is not known yet. Set it on the cloud: Admin, Shop PC.');
  };

  return (
    <>
      {s.backOnCloud && (
        <div className="fixed top-0 inset-x-0 z-50 bg-green-600 text-white text-center text-sm font-semibold py-2" data-testid="back-on-cloud">
          Back on cloud. Everything done on the shop PC was handed over.
        </div>
      )}

      {s.side === 'cloud' && (s.mode === 'waking' || s.mode === 'not-answering') && (
        <div className="fixed top-0 inset-x-0 z-50 bg-amber-500 text-white text-sm py-2 px-3 flex items-center justify-center gap-3" data-testid="waking-bar">
          <span className="font-semibold">
            {s.mode === 'waking' ? 'Cloud is waking up… nothing is lost, please wait.' : 'The cloud is not answering. Trying again…'}
          </span>
          {s.localUrl && (
            <button className="bg-white text-amber-700 rounded px-2 py-0.5 font-semibold" onClick={useLocal} data-testid="use-local-now">
              Use local server now
            </button>
          )}
        </div>
      )}

      {s.side === 'local' && (s.mode === 'emergency' || s.mode === 'returning') && (
        <div className="fixed top-0 inset-x-0 z-50 bg-orange-600 text-white text-sm py-2 px-3 flex flex-wrap items-center justify-center gap-3" data-testid="emergency-bar">
          <span className="font-bold tracking-wide">EMERGENCY MODE – local server</span>
          <span className="opacity-90">
            {s.healthyFor > 0
              ? s.pendingUpload > 0
                ? `Cloud is back. Handing over ${s.pendingUpload} change(s) first…`
                : autoScreen()
                  ? `Cloud is back. Going back in ${Math.max(0, s.healthySec - s.healthyFor)} s…`
                  : 'Cloud is back.'
              : 'The cloud cannot be reached. Work goes on here and is handed over later.'}
          </span>
          {!autoScreen() && s.mode === 'returning' && (
            <button className="bg-white text-orange-700 rounded px-2 py-0.5 font-semibold" onClick={() => failover.moveToCloud()} data-testid="back-to-cloud">
              Go back to the cloud
            </button>
          )}
        </div>
      )}

      {s.queued > 0 && (
        <div className="fixed bottom-14 inset-x-3 z-40 bg-white border-2 border-amber-400 rounded-xl shadow-lg p-3 text-sm flex items-center justify-between" data-testid="queue-banner">
          <span><b>{s.queued}</b> order{s.queued > 1 ? 's' : ''} saved on this phone, waiting to be sent. Do NOT take {s.queued > 1 ? 'them' : 'it'} again.</span>
          <button className="text-brand-700 font-semibold" onClick={() => void flushQueue((o, m) => toast.error(`Order for ${o.label} was refused: ${m}`))}>Send now</button>
        </div>
      )}

      <div
        className={`fixed bottom-2 right-2 z-40 rounded-full px-3 py-1 text-xs font-semibold shadow ${
          s.side === 'local' ? 'bg-orange-600 text-white'
          : s.mode === 'ok' ? 'bg-green-600 text-white' : 'bg-amber-500 text-white'}`}
        data-testid="status-light" data-mode={s.mode} data-side={s.side}
      >
        {s.side === 'local' ? '● Emergency – shop PC' : s.mode === 'ok' ? '● Cloud' : s.mode === 'waking' ? '● Cloud waking up' : '● Cloud not answering'}
      </div>
    </>
  );
}
