import React, { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { printing } from './api';
import { wsClient } from './ws';

/**
 * Printing from the browser without a click: when a ticket is queued for a "browser" printer that has
 * "print automatically" switched on, this screen opens the print page in a hidden frame and prints it.
 * Only the first open screen takes a ticket (claim), so two screens never print it twice.
 * Tip: starting Chrome with --kiosk-printing sends it straight to the default printer without the dialog.
 */
export function useAutoBrowserPrint(): void {
  const busy = useRef(false);
  const queue = useRef<string[]>([]);

  const run = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      while (queue.current.length) {
        const id = queue.current.shift()!;
        let claimed = false;
        try { claimed = (await printing.claim(id)).claimed; } catch { /* not logged in yet */ }
        if (!claimed) continue;
        await new Promise<void>((resolve) => {
          const frame = document.createElement('iframe');
          frame.setAttribute('data-testid', 'auto-print-frame');
          frame.style.cssText = 'position:fixed;left:-9999px;width:400px;height:600px;border:0';
          frame.src = `/print/${id}?auto=1&embedded=1`;
          const cleanup = () => { window.removeEventListener('message', onMsg); setTimeout(() => frame.remove(), 500); resolve(); };
          const onMsg = (e: MessageEvent) => {
            if (e.origin === location.origin && e.data?.rbPrint === 'done' && e.data.id === id) cleanup();
          };
          window.addEventListener('message', onMsg);
          setTimeout(cleanup, 90_000);
          document.body.appendChild(frame);
        });
      }
    } finally {
      busy.current = false;
    }
  };

  const add = (id: string) => {
    if (!queue.current.includes(id)) queue.current.push(id);
    void run();
  };

  useEffect(() => {
    const un = wsClient.on('print_job.queued', (e) => {
      const p = (e as { payload?: { printJobId?: string; browser?: boolean; autoPrint?: boolean } }).payload;
      if (p?.browser && p.autoPrint && p.printJobId) add(p.printJobId);
    });
    // tickets that arrived while no screen was open
    const sweep = () => {
      printing.browserWaiting().then((jobs) => jobs.filter((j) => j.auto).forEach((j) => add(j.id))).catch(() => undefined);
    };
    sweep();
    const t = setInterval(sweep, 20_000);
    return () => { un(); clearInterval(t); };
  }, []);
}

/** Red banner: "Kitchen printer not working" – with a way out (print in the browser) and nothing lost. */
export function PrintBanner() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['print-health'], queryFn: printing.health, refetchInterval: 5000 });

  useEffect(() => {
    const refresh = () => { void qc.invalidateQueries({ queryKey: ['print-health'] }); void qc.invalidateQueries({ queryKey: ['print-jobs'] }); };
    const offs = ['print_job.failed', 'print_job.done', 'print_job.queued'].map((n) => wsClient.on(n, refresh));
    return () => offs.forEach((o) => o());
  }, [qc]);

  if (!data) return null;

  const printHere = async (slot: string) => {
    const jobs = await printing.slotToBrowser(slot);
    void qc.invalidateQueries({ queryKey: ['print-health'] });
    if (jobs[0]) window.open(`/print/${jobs[0].id}`, '_blank');
  };

  return (
    <>
      {data.problems.map((p) => (
        <div key={p.slot} role="alert" data-testid="print-banner" className="bg-red-600 text-white px-4 py-2 text-sm flex flex-wrap items-center gap-3">
          <span className="font-semibold">⚠️ {p.label} not working</span>
          <span>{p.failedCount} ticket{p.failedCount === 1 ? '' : 's'} waiting — nothing is lost, they print when the printer works again.</span>
          {p.lastError && <span className="opacity-90">Reason: {p.lastError}</span>}
          <span className="ml-auto flex gap-2">
            <button data-testid="print-in-browser" onClick={() => void printHere(p.slot)} className="bg-white text-red-700 rounded px-3 py-1 font-medium">
              Print {p.slot === 'bill' ? 'this bill' : 'this KOT'} in the browser instead
            </button>
            <a href="/pos/print" className="bg-red-800 rounded px-3 py-1 underline">Print Queue</a>
          </span>
        </div>
      ))}
      {data.browserWaiting > 0 && (
        <div className="bg-amber-100 text-amber-900 px-4 py-2 text-sm" data-testid="browser-waiting">
          {data.browserWaiting} ticket{data.browserWaiting === 1 ? ' is' : 's are'} waiting to be printed in the browser — open the <a className="underline" href="/pos/print">Print Queue</a> and press “Print now”.
        </div>
      )}
    </>
  );
}
