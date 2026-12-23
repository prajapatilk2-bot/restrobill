import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import type { ReportColumn, ReportFilters } from '@restrobill/shared';
import { cashflowApi, reportsApi } from '../../lib/api';
import { Button, Input } from '../../components';
import { useCan } from '../../lib/permissions';

const addDays = (day: string, n: number): string => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function show(c: ReportColumn, v: string | number | undefined): string {
  if (v === undefined || v === '') return '';
  if (c.kind === 'money') return `₹${(Number(v) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (c.kind === 'percent') return `${Number(v)}%`;
  if (c.kind === 'int') return Number(v).toLocaleString('en-IN');
  return String(v);
}

/**
 * Reports. Only the reports this person may see are listed (each has its own permission), for any dates, with the same
 * numbers a download gives: CSV, Excel and PDF.
 */
export default function ReportsPage() {
  const can = useCan();
  const { data: kinds = [], isLoading } = useQuery({ queryKey: ['report-kinds'], queryFn: reportsApi.kinds });
  const { data: shopToday } = useQuery({ queryKey: ['cashflow-today'], queryFn: cashflowApi.today, retry: false });
  const [kind, setKind] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [source, setSource] = useState<ReportFilters['source']>('');
  const [groupBy, setGroupBy] = useState('category');
  const [asked, setAsked] = useState<{ kind: string; from: string; to: string; source: ReportFilters['source']; groupBy: string } | null>(null);

  useEffect(() => { if (!kind && kinds[0]) setKind(kinds[0].id); }, [kind, kinds]);
  useEffect(() => {
    if (!from) {
      const today = shopToday?.day ?? new Date().toLocaleDateString('en-CA');
      setFrom(addDays(today, -6)); setTo(today);
    }
  }, [shopToday, from]);

  const filters: Partial<ReportFilters> = { from, to, source, groupBy };
  const { data: result, isFetching, error } = useQuery({
    queryKey: ['report', asked],
    queryFn: () => reportsApi.run(asked!.kind, { from: asked!.from, to: asked!.to, source: asked!.source, groupBy: asked!.groupBy }),
    enabled: !!asked,
    retry: false,
  });

  const preset = (name: 'today' | 'yesterday' | 'week' | 'month'): void => {
    const today = shopToday?.day ?? new Date().toLocaleDateString('en-CA');
    if (name === 'today') { setFrom(today); setTo(today); }
    else if (name === 'yesterday') { setFrom(addDays(today, -1)); setTo(addDays(today, -1)); }
    else if (name === 'week') { setFrom(addDays(today, -6)); setTo(today); }
    else { setFrom(`${today.slice(0, 8)}01`); setTo(today); }
  };

  const download = async (format: 'csv' | 'xlsx' | 'pdf'): Promise<void> => {
    try { await reportsApi.download(kind, filters, format); toast.success(`${format.toUpperCase()} downloaded`); } catch (e) { toast.error((e as Error).message); }
  };

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  if (kinds.length === 0) return <div className="p-6 text-gray-600" data-testid="no-reports">You are not allowed to see any report. Ask the owner.</div>;
  const current = kinds.find((k) => k.id === kind);

  return (
    <div className="p-6 max-w-6xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Reports</h1>
        <p className="text-sm text-gray-500">Choose a report and the days. What each report counts is written under it.</p>
      </div>

      <section className="bg-white border rounded-lg p-4 space-y-3">
        <div className="grid md:grid-cols-4 gap-3 items-end">
          <label className="text-sm md:col-span-2">Report
            <select className="mt-1 w-full border rounded-lg px-3 py-2 text-sm" data-testid="report-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
              {kinds.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
            </select></label>
          <label className="text-sm">From<Input type="date" data-testid="report-from" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="text-sm">To<Input type="date" data-testid="report-to" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        {current && <p className="text-xs text-gray-500">{current.hint}</p>}
        <div className="flex flex-wrap gap-2 items-center">
          {(['today', 'yesterday', 'week', 'month'] as const).map((p) => (
            <button key={p} className="text-xs px-2 py-1 border rounded" data-testid={`report-preset-${p}`} onClick={() => preset(p)}>
              {p === 'today' ? 'Today' : p === 'yesterday' ? 'Yesterday' : p === 'week' ? 'Last 7 days' : 'This month'}
            </button>
          ))}
          <label className="text-sm flex items-center gap-2 ml-2">Where made
            <select className="border rounded px-2 py-1 text-sm" data-testid="report-source" value={source} onChange={(e) => setSource(e.target.value as ReportFilters['source'])}>
              <option value="">Everywhere</option>
              <option value="main">The main server</option>
              <option value="shop-pc">The shop PC in an emergency</option>
            </select></label>
          {kind === 'expenses' && (
            <label className="text-sm flex items-center gap-2">Group by
              <select className="border rounded px-2 py-1 text-sm" data-testid="report-group" value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
                <option value="category">Category</option><option value="vendor">Vendor</option><option value="day">Day</option>
              </select></label>
          )}
          <Button size="sm" data-testid="report-run" loading={isFetching} disabled={!kind || !from || !to} onClick={() => setAsked({ kind, from, to, source, groupBy })}>Show report</Button>
        </div>
      </section>

      {error && <div className="p-3 bg-red-50 border border-red-200 rounded text-sm text-red-700" data-testid="report-error">{(error as Error).message}</div>}

      {result && (
        <section className="bg-white border rounded-lg p-4 space-y-3" data-testid="report-result" data-kind={result.kind}>
          <div className="flex flex-wrap justify-between gap-2 items-start">
            <div>
              <h2 className="font-semibold text-lg" data-testid="report-title">{result.title}</h2>
              <div className="text-xs text-gray-500">{result.from === result.to ? result.from : `${result.from} to ${result.to}`} · {result.source}</div>
            </div>
            {can('reports.export') && (
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" data-testid="report-csv" onClick={() => void download('csv')}>CSV</Button>
                <Button size="sm" variant="secondary" data-testid="report-xlsx" onClick={() => void download('xlsx')}>Excel</Button>
                <Button size="sm" variant="secondary" data-testid="report-pdf" onClick={() => void download('pdf')}>PDF</Button>
              </div>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="report-table">
              <thead className="text-xs text-gray-500 border-b">
                <tr>{result.columns.map((c) => <th key={c.key} className={`py-1 px-2 ${c.kind === 'text' ? 'text-left' : 'text-right'}`}>{c.label}</th>)}</tr>
              </thead>
              <tbody>
                {result.rows.map((r, i) => (
                  <tr key={i} className="border-b last:border-0" data-testid="report-row">
                    {result.columns.map((c) => <td key={c.key} className={`py-1 px-2 ${c.kind === 'text' ? '' : 'text-right tabular-nums'}`} data-col={c.key}>{show(c, r[c.key])}</td>)}
                  </tr>
                ))}
                {result.rows.length === 0 && <tr><td colSpan={result.columns.length} className="py-6 text-center text-gray-400" data-testid="report-empty">Nothing to show for these days.</td></tr>}
              </tbody>
              {Object.keys(result.totals).length > 0 && result.rows.length > 0 && (
                <tfoot>
                  <tr className="font-semibold border-t-2" data-testid="report-totals">
                    {result.columns.map((c) => <td key={c.key} className={`py-1 px-2 ${c.kind === 'text' ? '' : 'text-right tabular-nums'}`} data-col={c.key}>{show(c, result.totals[c.key])}</td>)}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          <ul className="text-xs text-gray-500 list-disc pl-5 space-y-0.5" data-testid="report-notes">{result.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
        </section>
      )}
    </div>
  );
}
