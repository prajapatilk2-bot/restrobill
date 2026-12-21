import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { setupApi, standby, failoverApi, type StandbyDevice } from '../../lib/api';
import { Button, Modal, Spinner } from '../../components';

const ago = (iso: string | null): string => {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 90) return `${s} seconds ago`;
  if (s < 5400) return `${Math.round(s / 60)} minutes ago`;
  return new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
};

/** One page, two faces: on the cloud it makes pairing codes; on the shop PC it pairs and shows the copy. */
export default function StandbyPage() {
  const info = useQuery({ queryKey: ['setup-info'], queryFn: setupApi.info, retry: false });
  if (info.isLoading) return <div className="p-6"><Spinner /></div>;
  return info.data?.role === 'cloud' ? <CloudFace /> : <PcFace />;
}

// ─── on the cloud ──────────────────────────────────────────────────────────────

function CloudFace() {
  const qc = useQueryClient();
  const devices = useQuery({ queryKey: ['standby-devices'], queryFn: standby.devices, refetchInterval: 10_000 });
  const sum = useQuery({ queryKey: ['agent-summary'], queryFn: standby.agentSummary, refetchInterval: 5000 });
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [remove, setRemove] = useState<StandbyDevice | null>(null);

  const make = useMutation({ mutationFn: standby.makeCode, onSuccess: (c) => setCode(c), onError: (e: Error) => toast.error(e.message) });
  const del = useMutation({
    mutationFn: (id: string) => standby.removeDevice(id),
    onSuccess: () => { setRemove(null); toast.success('That PC was removed. It can no longer use the cloud.'); qc.invalidateQueries({ queryKey: ['standby-devices'] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const live = (devices.data ?? []).filter((d) => !d.revoked);
  const s = sum.data;
  const quiet = s && s.agentLastSeenAt ? Date.now() - new Date(s.agentLastSeenAt).getTime() > 120_000 : true;

  return (
    <div className="p-6 max-w-3xl space-y-6" data-testid="standby-cloud">
      <h1 className="text-2xl font-bold text-gray-900">Shop PC (standby copy and printing)</h1>
      <p className="text-sm text-gray-600">
        The shop PC keeps a copy of your restaurant and prints the tickets this cloud makes. Pair it once; it connects to the cloud by itself
        (nothing to set up on the shop router).
      </p>

      <section className="bg-white border rounded-xl p-5 space-y-3" data-testid="agent-card">
        <h2 className="font-semibold text-lg">Printing and WhatsApp through the shop PC</h2>
        {!s ? <Spinner /> : (
          <>
            {live.length === 0 && <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-900">No shop PC is paired yet, so tickets cannot come out of a printer. Pair one below.</div>}
            {live.length > 0 && quiet && <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800" data-testid="agent-quiet">The shop PC has not been heard from for a while (last: {ago(s.agentLastSeenAt)}). Is it switched on and connected to the internet?</div>}
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div className="border rounded-lg p-3"><div className="text-gray-500">Tickets waiting</div><div className="text-2xl font-bold" data-testid="print-waiting">{s.printWaiting}</div></div>
              <div className="border rounded-lg p-3"><div className="text-gray-500">Messages waiting</div><div className="text-2xl font-bold">{s.whatsappWaiting}</div></div>
            </div>
            {(s.printCheck > 0 || s.whatsappCheck > 0) && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800" data-testid="check-this-one">
                <b>{s.printCheck + s.whatsappCheck} to check.</b> The shop PC cannot be sure these were printed or sent. Look at the printer, then open <b>Printers</b> and press <b>Print again</b> only for a ticket that is missing. Nothing is sent twice by itself.
              </div>
            )}
          </>
        )}
      </section>

      <EmergencyAddress />

      <section className="bg-white border rounded-xl p-5 space-y-3">
        <h2 className="font-semibold text-lg">Pair a shop PC</h2>
        <p className="text-sm text-gray-600">Make a code, then type it on the shop PC (Admin, Standby copy). The code works once and for 15 minutes.</p>
        <Button onClick={() => make.mutate()} loading={make.isPending} data-testid="make-code">Make a pairing code</Button>
        {code && (
          <div className="bg-brand-50 border border-brand-200 rounded-xl p-4 space-y-1" data-testid="pairing-code-box">
            <div className="text-sm text-gray-600">Type this code on the shop PC:</div>
            <div className="text-4xl font-mono font-bold tracking-widest" data-testid="pairing-code">{code.code}</div>
            <div className="text-sm text-gray-600">Cloud address to type there: <b data-testid="cloud-address">{window.location.origin}</b></div>
            <div className="text-xs text-gray-500">Also needed on the shop PC: the secret you gave this cloud as PIN_PEPPER. Valid until {new Date(code.expiresAt).toLocaleTimeString('en-IN', { timeStyle: 'short' })}.</div>
          </div>
        )}
      </section>

      <section className="bg-white border rounded-xl p-5 space-y-2">
        <h2 className="font-semibold text-lg">Paired PCs</h2>
        {!devices.data ? <Spinner /> : live.length === 0 ? <div className="text-sm text-gray-500">None yet.</div> : (
          <ul className="divide-y">
            {live.map((d) => (
              <li key={d.id} className="py-2 flex items-center justify-between text-sm" data-testid="device-row">
                <div><b>{d.label || 'Shop PC'}</b> <span className="text-gray-500">· last heard {ago(d.lastSeenAt)}</span></div>
                <Button variant="secondary" onClick={() => setRemove(d)}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Modal open={!!remove} onClose={() => setRemove(null)} title="Remove this PC?">
        <p className="text-sm text-gray-700">{remove?.label || 'This PC'} will stop receiving tickets and stop copying the restaurant. It keeps the data it already has.</p>
        <div className="flex gap-2 justify-end mt-4">
          <Button variant="secondary" onClick={() => setRemove(null)}>Keep it</Button>
          <Button onClick={() => remove && del.mutate(remove.id)} loading={del.isPending} data-testid="confirm-remove">Remove it</Button>
        </div>
      </Modal>
    </div>
  );
}

// ─── on the shop PC ────────────────────────────────────────────────────────────

function PcFace() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['standby-pc'], queryFn: standby.pc, refetchInterval: 4000, retry: false });
  const [form, setForm] = useState({ cloudUrl: '', code: '', secret: '', label: 'Shop PC', confirmReplace: false });
  const [confirmUnpair, setConfirmUnpair] = useState(false);
  const refresh = (d: unknown) => { qc.setQueryData(['standby-pc'], d); };

  const pair = useMutation({
    mutationFn: () => standby.pair(form),
    onSuccess: (d) => { refresh(d); setForm({ ...form, code: '', secret: '' }); toast.success('Paired. Copying your restaurant now…'); },
    onError: (e: Error) => toast.error(e.message, { duration: 9000 }),
  });
  const unpair = useMutation({ mutationFn: standby.unpair, onSuccess: (d) => { refresh(d); setConfirmUnpair(false); toast.success('Pairing removed. This PC keeps its data.'); }, onError: (e: Error) => toast.error(e.message) });
  const pause = useMutation({ mutationFn: (p: boolean) => standby.pause(p), onSuccess: refresh, onError: (e: Error) => toast.error(e.message) });
  const agent = useMutation({ mutationFn: (on: boolean) => standby.agent(on), onSuccess: refresh, onError: (e: Error) => toast.error(e.message) });
  const sync = useMutation({ mutationFn: standby.syncNow, onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['standby-pc'] }); toast.success(r.applied ? `Copied ${r.applied} change(s)` : 'Already up to date'); }, onError: (e: Error) => toast.error(e.message) });

  if (q.isLoading) return <div className="p-6"><Spinner /></div>;
  if (q.isError) return <div className="p-6 text-red-700">This screen could not be loaded: {(q.error as Error).message}</div>;
  const st = q.data!.standby;
  const ag = q.data!.agent;

  if (!st.paired) {
    return (
      <div className="p-6 max-w-2xl space-y-5" data-testid="standby-pc-unpaired">
        <h1 className="text-2xl font-bold text-gray-900">Standby copy</h1>
        <p className="text-sm text-gray-600">
          Pair this PC with your cloud. It then keeps a current copy of your restaurant (menu, tables, staff with their PINs, settings, bills) so it can take over
          if the internet or the cloud is down, and it prints the cloud's kitchen tickets on this PC's printers.
        </p>
        <div className="bg-white border rounded-xl p-5 space-y-3">
          <label className="block text-sm">Cloud address
            <input className="mt-1 w-full border rounded-lg px-3 py-2" placeholder="https://your-name.onrender.com" value={form.cloudUrl} onChange={(e) => setForm({ ...form, cloudUrl: e.target.value })} data-testid="pair-url" />
          </label>
          <label className="block text-sm">Pairing code <span className="text-gray-500">(from the cloud: Admin, Shop PC)</span>
            <input className="mt-1 w-full border rounded-lg px-3 py-2 font-mono tracking-widest uppercase" placeholder="K7QM-4XPD" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} data-testid="pair-code" />
          </label>
          <label className="block text-sm">The secret <span className="text-gray-500">(the same PIN_PEPPER you gave the cloud)</span>
            <input type="password" autoComplete="off" className="mt-1 w-full border rounded-lg px-3 py-2" value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} data-testid="pair-secret" />
          </label>
          <label className="block text-sm">Name of this PC
            <input className="mt-1 w-full border rounded-lg px-3 py-2" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
          </label>
          <label className="flex items-start gap-2 text-sm bg-amber-50 border border-amber-200 rounded-lg p-3">
            <input type="checkbox" className="mt-1" checked={form.confirmReplace} onChange={(e) => setForm({ ...form, confirmReplace: e.target.checked })} data-testid="pair-confirm" />
            <span>If this PC already has its own menu, tables or bills, <b>replace them with the cloud's copy</b>. A backup is saved first.</span>
          </label>
          <Button onClick={() => pair.mutate()} loading={pair.isPending} disabled={!form.cloudUrl || !form.code || !form.secret} data-testid="pair-submit">Pair this PC</Button>
        </div>
      </div>
    );
  }

  const stale = st.lastOkAt ? Date.now() - new Date(st.lastOkAt).getTime() > 60_000 : true;
  const good = !st.lastError && !stale && !st.paused;
  return (
    <div className="p-6 max-w-2xl space-y-5" data-testid="standby-pc-paired">
      <h1 className="text-2xl font-bold text-gray-900">Standby copy</h1>

      <section className={`rounded-xl border p-5 space-y-2 ${st.paused ? 'bg-amber-50 border-amber-200' : good ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}`} data-testid="copy-status">
        <div className="font-semibold text-lg">
          {st.paused ? 'Copying is paused (this PC is being used on its own)' : good ? 'This PC has a current copy of your restaurant' : 'The copy is not up to date'}
        </div>
        <div className="text-sm text-gray-700">Cloud: {st.cloudUrl} · last copied {ago(st.lastOkAt)}{st.behind ? ` · ${st.behind} change(s) still to copy` : ''}</div>
        {st.lastError && <div className="text-sm text-red-800" data-testid="copy-error">{st.lastError}</div>}
        {!st.pinsLoaded && !st.lastError && <div className="text-sm text-gray-700">Staff PINs have not arrived yet.</div>}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button variant="secondary" onClick={() => sync.mutate()} loading={sync.isPending} disabled={st.paused}>Copy now</Button>
          <Button variant="secondary" onClick={() => pause.mutate(!st.paused)} data-testid="pause-toggle">{st.paused ? 'Resume copying' : 'Pause copying (use this PC on its own)'}</Button>
        </div>
        {st.paused && <div className="text-xs text-gray-600">While paused the cloud will not overwrite what is done on this PC. Resume when the cloud is back and you have checked nothing was done here.</div>}
      </section>

      <section className="bg-white border rounded-xl p-5 space-y-2" data-testid="agent-status">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-lg">Printing the cloud's tickets</h2>
          <label className="text-sm flex items-center gap-2"><input type="checkbox" checked={ag.enabled} onChange={(e) => agent.mutate(e.target.checked)} data-testid="agent-toggle" /> On</label>
        </div>
        <div className="text-sm text-gray-700">
          {ag.enabled ? `Asking the cloud for tickets · last asked ${ago(ag.lastPollAt)} · ${ag.handled} handled since this PC started.` : 'Switched off: this PC will not print the cloud\'s tickets.'}
        </div>
        {ag.lastError && <div className="text-sm text-red-800">{ag.lastError}</div>}
        {ag.waitingToReport > 0 && <div className="text-sm text-amber-800">{ag.waitingToReport} result(s) still to tell the cloud (it will keep trying).</div>}
        <div className="text-xs text-gray-500">Tickets are printed on this PC's own Printer Setup (Admin, Printers).</div>
      </section>

      <Button variant="secondary" onClick={() => setConfirmUnpair(true)} data-testid="unpair">Remove the pairing</Button>
      <Modal open={confirmUnpair} onClose={() => setConfirmUnpair(false)} title="Remove the pairing?">
        <p className="text-sm text-gray-700">This PC stops copying the cloud and stops printing its tickets. It keeps the data it has, and its bills carry on as before.</p>
        <div className="flex gap-2 justify-end mt-4">
          <Button variant="secondary" onClick={() => setConfirmUnpair(false)}>Keep it</Button>
          <Button onClick={() => unpair.mutate()} loading={unpair.isPending} data-testid="confirm-unpair">Remove</Button>
        </div>
      </Modal>
    </div>
  );
}

/** Where the shop's screens go when the cloud cannot be reached. The shop PC reports its own; the owner may type another. */
function EmergencyAddress() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['failover-settings'], queryFn: failoverApi.settings });
  const [val, setVal] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (u: string) => failoverApi.setLocalUrl(u),
    onSuccess: (d) => { qc.setQueryData(['failover-settings'], d); setVal(null); toast.success('Saved. Screens pick it up within a minute.'); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (!q.data) return null;
  const shown = val ?? q.data.localUrl ?? '';
  return (
    <section className="bg-white border rounded-xl p-5 space-y-2" data-testid="emergency-address">
      <h2 className="font-semibold text-lg">Emergency address</h2>
      <p className="text-sm text-gray-600">When the cloud does not answer for 15 seconds, the shop's screens move here by themselves. Only phones on the shop's Wi-Fi can reach it.</p>
      <div className="text-sm">The shop PC says it can be reached at: <b data-testid="reported-url">{q.data.reportedUrl ?? 'not known yet'}</b></div>
      <div className="flex gap-2">
        <input className="flex-1 border rounded-lg px-3 py-2" placeholder={q.data.reportedUrl ?? 'http://192.168.1.20:3000'} value={shown} onChange={(e) => setVal(e.target.value)} data-testid="local-url" />
        <Button variant="secondary" onClick={() => save.mutate(shown)} loading={save.isPending}>Save</Button>
      </div>
      <div className="text-xs text-gray-500">Leave it empty to use the address the shop PC reports.</div>
    </section>
  );
}
