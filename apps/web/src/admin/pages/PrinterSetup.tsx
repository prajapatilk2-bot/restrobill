import React, { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { printing as printingApi, menu as menuApi, type TestSlotResult } from '../../lib/api';
import { Button, Spinner } from '../../components';
import {
  DEFAULT_SLOT, BAUD_RATES, CODE_PAGES,
  type PrinterSetup, type PrinterSlot, type PrinterStation, type ConnectionType,
} from '@restrobill/shared';

const CONNECTIONS: { value: ConnectionType; label: string }[] = [
  { value: 'network', label: 'Network cable or Wi-Fi printer' },
  { value: 'windows', label: 'Printer installed on this Windows PC (USB cable)' },
  { value: 'serial', label: 'Bluetooth or serial (COM port) printer' },
  { value: 'browser', label: 'Any printer — print from the browser (A4, laser, inkjet, or a printer that only has a Windows driver)' },
  { value: 'screen', label: 'No printer — show on the Kitchen screen only' },
];

const field = 'mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm';

function SlotEditor({ id, title, value, onChange, allowScreen }: {
  id: string; title: string; value: PrinterSlot; onChange: (s: PrinterSlot) => void; allowScreen: boolean;
}) {
  const set = (patch: Partial<PrinterSlot>) => onChange({ ...value, ...patch });
  const [found, setFound] = useState<{ host: string; port: number; where: string }[] | null>(null);
  const [result, setResult] = useState<TestSlotResult | null>(null);

  const windows = useQuery({ queryKey: ['win-printers'], queryFn: printingApi.windowsPrinters, enabled: value.connection === 'windows' });
  const com = useQuery({ queryKey: ['com-ports'], queryFn: printingApi.comPorts, enabled: value.connection === 'serial' });

  const scan = useMutation({
    mutationFn: printingApi.scan,
    onSuccess: (r) => setFound(r.found),
    onError: () => toast.error('Could not search the network'),
  });
  const test = useMutation({
    mutationFn: () => printingApi.testSlot(value, title),
    onSuccess: (r) => setResult(r),
    onError: (e: Error) => setResult({ ok: false, mode: 'printer', message: `Not printed, because ${e.message}` }),
  });

  const isPrinter = value.connection === 'network' || value.connection === 'windows' || value.connection === 'serial';

  return (
    <div className="space-y-4" data-testid={`${id}-editor`}>
      <div>
        <label className="text-sm font-medium text-gray-700" htmlFor={`${id}-connection`}>How is this printer connected?</label>
        <select
          id={`${id}-connection`} data-testid={`${id}-connection`} className={field}
          value={value.connection}
          onChange={(e) => {
            const c = e.target.value as ConnectionType;
            set({ connection: c, paper: c === 'browser' ? value.paper : value.paper === 'a4' ? '80' : value.paper });
            setResult(null);
          }}
        >
          {CONNECTIONS.filter((c) => allowScreen || c.value !== 'screen').map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
      </div>

      {value.connection === 'network' && (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="text-sm font-medium text-gray-700" htmlFor={`${id}-host`}>Printer address (IP)</label>
              <input id={`${id}-host`} data-testid={`${id}-host`} className={field} placeholder="for example 192.168.1.50" value={value.host} onChange={(e) => set({ host: e.target.value })} />
            </div>
            <div>
              <label className="text-sm font-medium text-gray-700" htmlFor={`${id}-port`}>Port</label>
              <input id={`${id}-port`} data-testid={`${id}-port`} type="number" className={field} value={value.port} onChange={(e) => set({ port: parseInt(e.target.value, 10) || 9100 })} />
            </div>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <Button variant="secondary" size="sm" data-testid={`${id}-find`} loading={scan.isPending} onClick={() => { setFound(null); scan.mutate(); }}>
              🔍 Find my printer
            </Button>
            <span className="text-xs text-gray-500">Looks for printers on your network (port 9100). Takes a few seconds.</span>
          </div>
          {found && (
            found.length === 0 ? (
              <p data-testid={`${id}-found-none`} className="text-sm text-amber-700 bg-amber-50 rounded p-2">
                No printer answered. Check that it is switched on and joined to the same network (cable or Wi-Fi), or type its IP address above.
              </p>
            ) : (
              <ul className="space-y-1" data-testid={`${id}-found`}>
                {found.map((f) => (
                  <li key={f.host} className="flex items-center gap-3 text-sm bg-green-50 border border-green-200 rounded px-3 py-1.5">
                    <span>✓ Printer found at <b>{f.host}</b> <span className="text-gray-500">({f.where})</span></span>
                    <Button size="sm" data-testid={`${id}-use-${f.host}`} onClick={() => set({ host: f.host, port: f.port })}>Use this printer</Button>
                  </li>
                ))}
              </ul>
            )
          )}
        </div>
      )}

      {value.connection === 'windows' && (
        <div className="space-y-2">
          <label className="text-sm font-medium text-gray-700" htmlFor={`${id}-windows`}>Pick your printer</label>
          <select id={`${id}-windows`} data-testid={`${id}-windows-printer`} className={field} value={value.windowsPrinter} onChange={(e) => set({ windowsPrinter: e.target.value })}>
            <option value="">— choose a printer —</option>
            {(windows.data?.printers ?? []).map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
            {value.windowsPrinter && !(windows.data?.printers ?? []).some((p) => p.name === value.windowsPrinter) && <option value={value.windowsPrinter}>{value.windowsPrinter} (saved)</option>}
          </select>
          {windows.isLoading && <p className="text-xs text-gray-500">Looking for printers…</p>}
          {windows.data?.message && <p className="text-sm text-amber-700 bg-amber-50 rounded p-2">{windows.data.message}</p>}
          <p className="text-xs text-gray-500">The printer must be installed in Windows (it appears under “Printers &amp; scanners”). It does <b>not</b> have to be shared.</p>
          <Button variant="ghost" size="sm" onClick={() => void windows.refetch()}>↻ Look again</Button>
        </div>
      )}

      {value.connection === 'serial' && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium text-gray-700" htmlFor={`${id}-com`}>COM port</label>
              <select id={`${id}-com`} data-testid={`${id}-com-port`} className={field} value={value.comPort} onChange={(e) => set({ comPort: e.target.value })}>
                <option value="">— choose a port —</option>
                {(com.data?.ports ?? []).map((p) => <option key={p.port} value={p.port}>{p.name}</option>)}
                {value.comPort && !(com.data?.ports ?? []).some((p) => p.port === value.comPort) && <option value={value.comPort}>{value.comPort} (saved)</option>}
              </select>
            </div>
            <div>
              <label className="text-sm font-medium text-gray-700" htmlFor={`${id}-baud`}>Speed (baud rate)</label>
              <select id={`${id}-baud`} data-testid={`${id}-baud`} className={field} value={value.baudRate} onChange={(e) => set({ baudRate: parseInt(e.target.value, 10) })}>
                {BAUD_RATES.map((b) => <option key={b} value={b}>{b}{b === 9600 ? ' (most common)' : ''}</option>)}
              </select>
            </div>
          </div>
          {com.data?.message && <p className="text-sm text-amber-700 bg-amber-50 rounded p-2">{com.data.message}</p>}
          <p className="text-xs text-gray-500">For a Bluetooth printer: pair it in Windows first. Windows then gives it a COM port, which you pick here.</p>
          <Button variant="ghost" size="sm" onClick={() => void com.refetch()}>↻ Look again</Button>
        </div>
      )}

      {value.connection === 'browser' && (
        <div className="space-y-2 bg-gray-50 rounded-lg p-3">
          <p className="text-sm text-gray-700">
            The ticket opens as a clean page and your browser’s normal print window appears — pick any printer your PC can print to.
          </p>
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="checkbox" data-testid={`${id}-auto`} checked={value.autoBrowserPrint} onChange={(e) => set({ autoBrowserPrint: e.target.checked })} />
            Print by itself on the POS and Kitchen screens (needs one of those screens to stay open)
          </label>
          <p className="text-xs text-gray-500">To skip the print window completely, see “Skip the print window” in <Link className="underline" to="/admin/printer-help">Printer help</Link>.</p>
        </div>
      )}

      {value.connection === 'screen' && (
        <p className="text-sm text-gray-700 bg-gray-50 rounded-lg p-3">
          Nothing is printed. Tickets appear on the Kitchen screen: open <a className="underline" href="/kitchen" target="_blank" rel="noreferrer">/kitchen</a> on a tablet or PC in the kitchen and press “Ready” when the food is done.
        </p>
      )}

      {value.connection !== 'screen' && (
        <div>
          <label className="text-sm font-medium text-gray-700" htmlFor={`${id}-paper`}>Paper width</label>
          <select id={`${id}-paper`} data-testid={`${id}-paper`} className={field} value={value.paper} onChange={(e) => set({ paper: e.target.value as PrinterSlot['paper'] })}>
            <option value="58">58 mm (small receipt roll)</option>
            <option value="80">80 mm (standard receipt roll)</option>
            {value.connection === 'browser' && <option value="a4">A4 (normal paper)</option>}
          </select>
        </div>
      )}

      {isPrinter && (
        <div className="space-y-2">
          <div className="text-sm font-medium text-gray-700">How should the text be sent?</div>
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="radio" name={`${id}-style`} data-testid={`${id}-style-text`} checked={value.printStyle === 'text'} onChange={() => set({ printStyle: 'text' })} />
            <span><b>Normal text</b> — fastest. Works on every receipt printer.</span>
          </label>
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="radio" name={`${id}-style`} data-testid={`${id}-style-picture`} checked={value.printStyle === 'picture'} onChange={() => set({ printStyle: 'picture' })} />
            <span><b>Text as picture</b> — the ₹ sign always prints correctly, on any printer that can print pictures. A little slower.</span>
          </label>
          {value.printStyle === 'text' && (
            <label className="flex items-center gap-2 text-sm cursor-pointer ml-6">
              <input type="checkbox" data-testid={`${id}-rs`} checked={value.rupeeAsRs} onChange={(e) => set({ rupeeAsRs: e.target.checked })} />
              Print the rupee sign as “Rs.” (recommended — the ₹ sign shows as a strange letter on many printers)
            </label>
          )}
          <details className="text-sm ml-6">
            <summary className="cursor-pointer text-gray-600">Advanced: code page</summary>
            <select data-testid={`${id}-codepage`} className={field} value={value.codePage} onChange={(e) => set({ codePage: parseInt(e.target.value, 10) })}>
              {CODE_PAGES.map((c) => <option key={c.n} value={c.n}>{c.label}</option>)}
            </select>
            <p className="text-xs text-gray-500 mt-1">Only change this if letters print wrongly. Leave on “Printer default” otherwise.</p>
          </details>
        </div>
      )}

      <div className="pt-2 border-t space-y-2">
        <Button variant="secondary" data-testid={`${id}-test`} loading={test.isPending} onClick={() => { setResult(null); test.mutate(); }}>
          🖨️ Test print
        </Button>
        <span className="text-xs text-gray-500 ml-2">Prints a test page with a line-width check, the ₹ sign, and a paper cut. You can test before you save.</span>
        {result && (
          <div data-testid={`${id}-result`} data-ok={result.ok} className={`text-sm rounded-lg p-3 ${result.ok ? 'bg-green-50 text-green-800 border border-green-200' : 'bg-red-50 text-red-800 border border-red-200'}`}>
            <b>{result.ok && result.mode === 'printer' ? 'Printed.' : result.ok ? 'Ready.' : 'Not printed.'}</b>{' '}
            {result.message.replace(/^Printed\.\s*/, '').replace(/^Not printed, because /, 'Because ')}
            {result.jobId && (
              <div className="mt-2">
                <a className="inline-block px-3 py-1 rounded bg-brand-500 text-white" data-testid={`${id}-open-test-page`} href={`/print/${result.jobId}`} target="_blank" rel="noreferrer">Open the test page</a>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default function PrinterSetupPage() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['printer-setup'], queryFn: printingApi.getSetup });
  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: menuApi.listCategories });
  const [draft, setDraft] = useState<PrinterSetup | null>(null);

  useEffect(() => { if (data && !draft) setDraft(data.setup); }, [data, draft]);

  const save = useMutation({
    mutationFn: () => printingApi.saveSetup(draft!),
    onSuccess: (r) => { setDraft(r.setup); qc.invalidateQueries({ queryKey: ['printer-setup'] }); toast.success('Printer setup saved'); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading || !draft) return <div className="p-6"><Spinner /></div>;

  const upd = (patch: Partial<PrinterSetup>) => setDraft({ ...draft, ...patch });
  const setStation = (i: number, patch: Partial<PrinterStation>) =>
    upd({ stations: draft.stations.map((s, n) => (n === i ? { ...s, ...patch } : s)) });

  return (
    <div className="p-6 max-w-3xl space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Printer Setup</h1>
        <Link to="/admin/printer-help" className="text-sm text-brand-600 underline">Printer help (English / हिन्दी)</Link>
      </div>
      <p className="text-sm text-gray-600">
        Tell RestroBill which printer to use for kitchen tickets (KOT) and for customer bills. Press <b>Test print</b> on each one, then <b>Save</b>.
        If a printer stops working, tickets wait safely in the Print Queue and print when it is back.
      </p>

      <label className="flex items-center gap-2 bg-white border rounded-xl p-4 cursor-pointer">
        <input type="checkbox" data-testid="same-for-both" checked={draft.sameForBoth} onChange={(e) => upd({ sameForBoth: e.target.checked })} />
        <span className="font-medium">Use the same printer for both</span>
        <span className="text-sm text-gray-500">(kitchen tickets and customer bills come out of one printer)</span>
      </label>

      <section className="bg-white border rounded-xl p-5 space-y-4" data-testid="kitchen-card">
        <h2 className="font-semibold text-lg">{draft.sameForBoth ? 'Printer (kitchen tickets and bills)' : 'Kitchen (KOT)'}</h2>
        <SlotEditor id="kitchen" title="Kitchen printer" value={draft.kitchen} allowScreen={!draft.sameForBoth} onChange={(kitchen) => upd({ kitchen })} />
      </section>

      {!draft.sameForBoth && (
        <section className="bg-white border rounded-xl p-5 space-y-4" data-testid="bill-card">
          <h2 className="font-semibold text-lg">Bill (customer receipt)</h2>
          <SlotEditor id="bill" title="Bill printer" value={draft.bill} allowScreen={false} onChange={(bill) => upd({ bill })} />
        </section>
      )}

      <section className="bg-white border rounded-xl p-5 space-y-4" data-testid="stations-card">
        <div>
          <h2 className="font-semibold text-lg">Kitchen stations <span className="text-sm font-normal text-gray-500">(optional)</span></h2>
          <p className="text-sm text-gray-600">Send some menu categories to a different printer, for example Tandoor or Drinks. Everything else still goes to the Kitchen printer above.</p>
        </div>
        {draft.stations.map((st, i) => (
          <div key={st.id} className="border rounded-lg p-4 space-y-3" data-testid={`station-card-${i}`}>
            <div className="flex items-center gap-3">
              <input className={field + ' flex-1'} placeholder="Station name, e.g. Tandoor" aria-label={`Station ${i + 1} name`} data-testid={`station-${i}-name`} value={st.name} onChange={(e) => setStation(i, { name: e.target.value })} />
              <Button variant="ghost" size="sm" onClick={() => upd({ stations: draft.stations.filter((_, n) => n !== i) })}>Remove</Button>
            </div>
            <div>
              <div className="text-sm font-medium text-gray-700">Menu categories for this station</div>
              <div className="flex flex-wrap gap-3 mt-1">
                {categories.map((c) => (
                  <label key={c.id} className="flex items-center gap-1 text-sm cursor-pointer">
                    <input type="checkbox" data-testid={`station-${i}-cat-${c.name}`} checked={st.categoryIds.includes(c.id)}
                      onChange={(e) => setStation(i, {
                        categoryIds: e.target.checked ? [...st.categoryIds, c.id] : st.categoryIds.filter((x) => x !== c.id),
                      })} />
                    {c.name}
                  </label>
                ))}
                {categories.length === 0 && <span className="text-sm text-gray-500">Add menu categories first (Admin → Menu).</span>}
              </div>
            </div>
            <SlotEditor id={`station-${i}`} title={`${st.name || 'Station'} printer`} value={st.slot} allowScreen onChange={(slot) => setStation(i, { slot })} />
          </div>
        ))}
        <Button variant="secondary" data-testid="add-station" onClick={() => upd({
          stations: [...draft.stations, { id: `st-${Date.now().toString(36)}`, name: '', categoryIds: [], slot: { ...DEFAULT_SLOT } }],
        })}>+ Add a station</Button>
      </section>

      <div className="flex items-center gap-3">
        <Button size="lg" data-testid="save-printers" loading={save.isPending} onClick={() => save.mutate()}>Save printer setup</Button>
        {!data?.configured && <span className="text-sm text-amber-700">Not saved yet — your old printer settings are being used.</span>}
      </div>
    </div>
  );
}
