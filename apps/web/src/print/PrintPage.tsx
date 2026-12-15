import React, { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { printing } from '../lib/api';
import { PrintDocument } from '../components/PrintDocument';

/**
 * /print/<job id>  – the ticket as a clean page. Press "Print" (or it prints by itself with ?auto=1),
 * then pick any printer Windows can print to. Works for A4, laser, inkjet, driver-only printers…
 */
export default function PrintPage() {
  const jobId = location.pathname.split('/').filter(Boolean)[1] ?? '';
  const params = new URLSearchParams(location.search);
  const auto = params.get('auto') === '1';
  const embedded = params.get('embedded') === '1';
  const [state, setState] = useState<'ready' | 'printing' | 'printed'>('ready');
  const started = useRef(false);

  const { data, error } = useQuery({
    queryKey: ['print-doc', jobId],
    queryFn: () => printing.jobDoc(jobId),
    retry: false,
  });

  const finish = async () => {
    try { await printing.browserPrinted(jobId); } catch { /* already done */ }
    setState('printed');
    if (embedded) window.parent.postMessage({ rbPrint: 'done', id: jobId }, location.origin);
  };

  const doPrint = () => {
    setState('printing');
    let finished = false;
    const done = () => { if (!finished) { finished = true; void finish(); } };
    window.addEventListener('afterprint', done, { once: true });
    window.print();
    // some browsers (and print-to-PDF) never send "afterprint": do not leave the ticket waiting forever
    setTimeout(done, 4000);
  };

  useEffect(() => {
    if (auto && data && !started.current) {
      started.current = true;
      setTimeout(doPrint, 300);
    }
  }, [auto, data]);

  if (error) {
    return (
      <div style={{ padding: 24, fontFamily: 'Arial' }} data-testid="print-error">
        <h2>This ticket cannot be shown</h2>
        <p>{(error as Error).message}. Please log in to RestroBill first, then try again.</p>
      </div>
    );
  }
  if (!data) return <div style={{ padding: 24, fontFamily: 'Arial' }}>Loading…</div>;

  return (
    <div>
      <style>{`@media print { .no-print { display: none !important; } body { background: #fff; } }`}</style>
      <div className="no-print" style={{ padding: 12, background: '#f3f4f6', borderBottom: '1px solid #ddd', fontFamily: 'Arial', display: embedded ? 'none' : 'flex', gap: 12, alignItems: 'center' }}>
        <button onClick={doPrint} data-testid="print-now" style={{ padding: '8px 16px', background: '#ea580c', color: '#fff', border: 0, borderRadius: 6, fontSize: 15 }}>
          🖨️ Print
        </button>
        <span>
          {state === 'ready' && 'Press Print, then choose your printer.'}
          {state === 'printing' && 'Choose your printer in the print window…'}
          {state === 'printed' && '✓ Printed. You can close this page.'}
        </span>
        <span style={{ marginLeft: 'auto', color: '#6b7280' }}>
          {data.label ?? ''} · paper: {data.paper === 'a4' ? 'A4' : `${data.paper} mm`}
        </span>
      </div>
      <div style={{ padding: embedded ? 0 : 16 }}>
        <PrintDocument doc={data.doc} paper={data.paper} />
      </div>
    </div>
  );
}
