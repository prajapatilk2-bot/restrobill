import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { cashflowApi, rupeesDisplay } from '../../lib/api';
import { Badge, Button, Input } from '../../components';
import { useCan } from '../../lib/permissions';

/** The day's money: what came in by each mode, what went back out, and whether the cash drawer agrees. */
export default function DayEndPage() {
  const qc = useQueryClient();
  const can = useCan();
  // "today" is the shop's today, asked from the server (a browser or a cloud server may be in another timezone)
  const [day, setDay] = useState('');
  const { data: shopToday } = useQuery({ queryKey: ['cashflow-today'], queryFn: cashflowApi.today });
  useEffect(() => { if (!day && shopToday) setDay(shopToday.day); }, [day, shopToday]);
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [opening, setOpening] = useState('');
  const [note, setNote] = useState('');

  const { data, isLoading, isError, error } = useQuery({ queryKey: ['cashflow', day], queryFn: () => cashflowApi.day(day), enabled: !!day });

  const saveOpening = useMutation({
    mutationFn: () => cashflowApi.setOpening(day, Math.round((parseFloat(opening) || 0) * 100)),
    onSuccess: () => { toast.success('Saved'); setOpening(''); void qc.invalidateQueries({ queryKey: ['cashflow', day] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const close = useMutation({
    mutationFn: () => cashflowApi.close(day, Object.fromEntries(Object.entries(counted).map(([k, v]) => [k, Math.round((parseFloat(v) || 0) * 100)])), note.trim() || undefined),
    onSuccess: () => { toast.success('The day is closed'); void qc.invalidateQueries({ queryKey: ['cashflow', day] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;
  if (isError || !data) return <div className="p-6 text-red-700">{(error as Error)?.message ?? 'Could not load the day.'}</div>;

  return (
    <div className="p-6 max-w-3xl space-y-5">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">The day&apos;s money</h1>
          <p className="text-sm text-gray-500">What came in, what went back, and what should be in the drawer.</p>
        </div>
        <label>
          <span className="text-xs text-gray-500">Day</span>
          <Input type="date" data-testid="cash-day" value={day} onChange={(e) => { setDay(e.target.value); setCounted({}); }} />
        </label>
      </div>

      {data.closed && (
        <div className="bg-green-50 border border-green-200 rounded p-3 text-sm" data-testid="day-closed">
          Closed by {data.closedByName ?? 'someone'} on {new Date(data.closedAt!).toLocaleString()}.
          {data.note && <> Note: {data.note}</>}
        </div>
      )}

      <section className="bg-white border rounded-lg p-4 space-y-2">
        <h2 className="font-semibold text-sm">Cash at the start of the day</h2>
        <div className="flex gap-2 items-end">
          <div className="text-lg font-semibold" data-testid="cash-opening">{rupeesDisplay(data.opening)}</div>
          {can('cash.manage') && !data.closed && (
            <>
              <label className="w-40"><span className="text-xs text-gray-500">Change it to ₹</span>
                <Input type="number" min="0" data-testid="opening-input" value={opening} onChange={(e) => setOpening(e.target.value)} /></label>
              <Button size="sm" variant="secondary" data-testid="opening-save" loading={saveOpening.isPending} disabled={!opening} onClick={() => saveOpening.mutate()}>Save</Button>
            </>
          )}
        </div>
      </section>

      <section className="bg-white border rounded-lg p-4">
        <h2 className="font-semibold text-sm mb-2">Money by payment mode</h2>
        <table className="w-full text-sm">
          <thead className="text-xs text-gray-500">
            <tr><th className="text-left py-1">Mode</th><th className="text-right">Taken</th><th className="text-right">Given back</th><th className="text-right">Spent</th><th className="text-right">Net</th>
              {!data.closed && can('cash.manage') && <th className="text-right">Counted</th>}</tr>
          </thead>
          <tbody>
            {data.modes.map((m) => (
              <tr key={m.mode} className="border-t" data-testid={`cash-mode-${m.mode}`}>
                <td className="py-1">{m.name}{m.isCash && <span className="text-xs text-gray-400"> (cash)</span>}</td>
                <td className="text-right">{rupeesDisplay(m.taken)}</td>
                <td className="text-right text-red-600">{m.givenBack ? `−${rupeesDisplay(m.givenBack)}` : '—'}</td>
                <td className="text-right text-red-600" data-testid={`cash-spent-${m.mode}`}>{m.spent ? `−${rupeesDisplay(m.spent)}` : '—'}</td>
                <td className="text-right font-medium">{rupeesDisplay(m.net)}</td>
                {!data.closed && can('cash.manage') && (
                  <td className="text-right">
                    <Input type="number" min="0" className="w-28 text-right" data-testid={`counted-${m.mode}`}
                      value={counted[m.mode] ?? ''} onChange={(e) => setCounted({ ...counted, [m.mode]: e.target.value })} />
                  </td>
                )}
                {data.closed && m.counted !== null && (
                  <td className="text-right">{rupeesDisplay(m.counted)}{m.difference !== null && m.difference !== 0 && (
                    <Badge variant={m.difference < 0 ? 'red' : 'yellow'}>{m.difference < 0 ? 'short' : 'extra'} {rupeesDisplay(Math.abs(m.difference))}</Badge>
                  )}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="bg-white border rounded-lg p-4 text-sm space-y-1">
        <h2 className="font-semibold mb-1">Cash drawer</h2>
        <div className="flex justify-between"><span>Should be in the drawer</span><span className="font-semibold" data-testid="expected-cash">{rupeesDisplay(data.expectedCash)}</span></div>
        {data.countedCash !== null && <div className="flex justify-between"><span>Counted</span><span>{rupeesDisplay(data.countedCash)}</span></div>}
        {data.difference !== null && (
          <div className={`flex justify-between font-semibold ${data.difference === 0 ? 'text-green-700' : 'text-red-700'}`} data-testid="cash-difference">
            <span>Difference</span><span>{data.difference === 0 ? 'None' : rupeesDisplay(data.difference)}</span>
          </div>
        )}
      </section>

      <section className="bg-white border rounded-lg p-4 text-sm space-y-1">
        <h2 className="font-semibold mb-1">Bills today</h2>
        <div className="flex justify-between"><span>Bills</span><span data-testid="bill-count">{data.bills.count}</span></div>
        <div className="flex justify-between"><span>Sales</span><span>{rupeesDisplay(data.bills.sales)}</span></div>
        <div className="flex justify-between text-gray-500"><span>Tax in that</span><span>{rupeesDisplay(data.bills.tax)}</span></div>
        <div className="flex justify-between"><span>Discounts</span><span>−{rupeesDisplay(data.bills.discount)}</span></div>
        <div className="flex justify-between"><span>Offers</span><span>−{rupeesDisplay(data.bills.offers)}</span></div>
        <div className="flex justify-between"><span>Free (complimentary)</span><span>{rupeesDisplay(data.bills.complimentary)}</span></div>
        <div className="flex justify-between"><span>Non-tax bills</span><span data-testid="nontax-total">{rupeesDisplay(data.bills.nonTax)}</span></div>
        <div className="flex justify-between"><span>Cancelled (void)</span><span>{rupeesDisplay(data.bills.voided)}</span></div>
        <div className="flex justify-between"><span>Given back (refunds)</span><span>−{rupeesDisplay(data.bills.refunds)}</span></div>
        <div className="flex justify-between"><span>Spent on expenses</span><span data-testid="expenses-total">−{rupeesDisplay(data.expenses.total)}</span></div>
        {data.expenses.waiting > 0 && <div className="text-xs text-amber-700">{data.expenses.waiting} expense{data.expenses.waiting > 1 ? 's are' : ' is'} waiting to be approved and not counted yet.</div>}
      </section>

      {can('cash.manage') && !data.closed && (
        <section className="bg-white border rounded-lg p-4 space-y-2">
          <h2 className="font-semibold text-sm">Close the day</h2>
          <p className="text-xs text-gray-500">Type what you counted in each mode above, then close. The difference is saved in the audit log.</p>
          <Input data-testid="close-note" placeholder="Note (optional) — for example why the cash is short" value={note} onChange={(e) => setNote(e.target.value)} />
          <Button variant="primary" data-testid="close-day" loading={close.isPending} onClick={() => close.mutate()}>Close the day</Button>
        </section>
      )}
    </div>
  );
}
