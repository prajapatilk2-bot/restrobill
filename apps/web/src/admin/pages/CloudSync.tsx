import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { cloudSync, type CloudSyncStatus } from '../../lib/api';

function ago(iso: string | null): string {
  if (!iso) return 'never';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 48) return `${Math.round(mins / 60)} h ago`;
  return new Date(iso).toLocaleString('en-IN');
}

const STATE: Record<CloudSyncStatus['state'], { label: string; cls: string; help: string }> = {
  not_paired: { label: 'Not linked', cls: 'bg-gray-100 text-gray-700', help: 'This PC is not sending anything to the cloud.' },
  synced:     { label: 'Up to date', cls: 'bg-green-100 text-green-800', help: 'Everything on this PC has reached the cloud.' },
  pending:    { label: 'Waiting to send', cls: 'bg-yellow-100 text-yellow-800', help: 'New data will be sent at the next check-in.' },
  syncing:    { label: 'Sending now…', cls: 'bg-blue-100 text-blue-800', help: 'Please wait. Billing is not affected.' },
  retrying:   { label: 'Cloud not reachable', cls: 'bg-orange-100 text-orange-800', help: 'Billing carries on normally. Data is kept here and sent automatically when the cloud answers.' },
  blocked:    { label: 'Link removed', cls: 'bg-red-100 text-red-800', help: 'The cloud no longer accepts this PC. Link it again with a new code.' },
};

export default function CloudSyncPage() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['cloud-sync'], queryFn: cloudSync.status, refetchInterval: 4000 });
  const dead = useQuery({ queryKey: ['cloud-dead'], queryFn: cloudSync.deadLetters, refetchInterval: 15000 });
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const [backupPw, setBackupPw] = useState('');
  const refresh = () => { qc.invalidateQueries({ queryKey: ['cloud-sync'] }); qc.invalidateQueries({ queryKey: ['cloud-dead'] }); };
  const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Something went wrong');

  const pair = useMutation({
    mutationFn: () => cloudSync.pair(url.trim(), code.trim()),
    onSuccess: () => { toast.success('Linked. First upload started.'); setCode(''); refresh(); },
    onError: fail,
  });
  const unpair = useMutation({ mutationFn: cloudSync.unpair, onSuccess: () => { toast.success('Unlinked'); refresh(); }, onError: fail });
  const now = useMutation({ mutationFn: cloudSync.now, onSuccess: () => { toast.success('Sending started'); refresh(); }, onError: fail });
  const retry = useMutation({ mutationFn: cloudSync.retryDeadLetters, onSuccess: (r) => { toast.success(`${r.requeued} record(s) queued again`); refresh(); }, onError: fail });
  const interval = useMutation({ mutationFn: (m: number) => cloudSync.setInterval(m), onSuccess: refresh, onError: fail });
  const setPw = useMutation({
    mutationFn: () => cloudSync.setBackupPassword(backupPw),
    onSuccess: () => { toast.success('Backup password saved on this PC'); setBackupPw(''); refresh(); },
    onError: fail,
  });
  const backup = useMutation({ mutationFn: cloudSync.backupNow, onSuccess: () => { toast.success('Backup saved'); refresh(); }, onError: fail });

  if (isLoading || !data) return <div className="p-6 text-gray-500">Loading…</div>;
  const s = data.sync;
  const b = data.backup;
  const st = STATE[s.state];

  return (
    <div className="p-6 max-w-3xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Cloud Sync</h1>
        <span className={`px-3 py-1 rounded-full text-sm font-medium ${st.cls}`}>{st.label}</span>
      </div>
      <p className="text-sm text-gray-600">
        This PC stays the only place where orders, KOTs and bills are made. It saves everything here first and then copies it to your cloud
        copy so you can see sales on your phone. If the internet or the cloud is down, nothing changes in the restaurant.
      </p>

      {!s.paired || s.state === 'blocked' ? (
        <div className="bg-white border rounded-xl p-5 space-y-3">
          <h2 className="font-semibold">{s.state === 'blocked' ? 'Link this PC again' : 'Link this PC to your cloud'}</h2>
          <p className="text-sm text-gray-600">
            Open your cloud page, log in, press <b>Billing PCs → Make a pairing code</b>, then type the cloud address and the code here.
            The code works once and for 15 minutes.
          </p>
          <input className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="Cloud address, e.g. https://your-name.onrender.com"
                 value={url} onChange={(e) => setUrl(e.target.value)} />
          <input className="w-full border rounded-lg px-3 py-2 text-sm font-mono tracking-wider" placeholder="Pairing code, e.g. AB3DE-FG7HJ"
                 value={code} onChange={(e) => setCode(e.target.value)} />
          <button disabled={pair.isPending || !url || !code} onClick={() => pair.mutate()}
                  className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm disabled:opacity-50">
            {pair.isPending ? 'Linking… (the free cloud can take a minute to wake up)' : 'Link this PC'}
          </button>
        </div>
      ) : null}

      {s.paired && (
        <div className="bg-white border rounded-xl p-5 space-y-3">
          <div className="text-sm text-gray-600">{st.help}</div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
            <dt className="text-gray-500">Linked to</dt><dd>{s.restaurantName} <span className="text-gray-400 break-all">({s.cloudUrl})</span></dd>
            <dt className="text-gray-500">Waiting to be sent</dt><dd className="font-semibold">{s.pendingChanges}{s.oldestPendingAt ? ` (oldest ${ago(s.oldestPendingAt)})` : ''}</dd>
            <dt className="text-gray-500">Last successful send</dt><dd>{ago(s.lastSuccessAt)}</dd>
            <dt className="text-gray-500">Last try</dt><dd>{ago(s.lastAttemptAt)}</dd>
            <dt className="text-gray-500">Failed tries in a row</dt><dd>{s.consecutiveFailures}</dd>
            <dt className="text-gray-500">Next automatic send</dt><dd>{s.nextRunAt ? new Date(s.nextRunAt).toLocaleTimeString('en-IN') : '-'}</dd>
          </dl>
          {s.lastError && <div className="text-sm bg-red-50 text-red-700 rounded-lg p-3">Last problem: {s.lastError}</div>}
          {s.rejectedByCloudConfig > 0 && (
            <div className="text-sm bg-yellow-50 text-yellow-800 rounded-lg p-3">
              {s.rejectedByCloudConfig} change(s) from the cloud were not applied because this PC had a newer change. The PC version was kept.
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button onClick={() => now.mutate()} disabled={now.isPending} className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm disabled:opacity-50">Send now</button>
            <label className="text-sm text-gray-600 flex items-center gap-2">
              Check in every
              <select className="border rounded px-2 py-1" value={s.intervalMinutes} onChange={(e) => interval.mutate(Number(e.target.value))}>
                {[5, 10, 15, 30, 60].map((m) => <option key={m} value={m}>{m} min</option>)}
              </select>
            </label>
            <button onClick={() => { if (window.confirm('Unlink this PC from the cloud? Billing is not affected. Data already on the cloud stays there.')) unpair.mutate(); }}
                    className="ml-auto px-3 py-2 rounded-lg border text-sm text-red-600">Unlink</button>
          </div>
        </div>
      )}

      {s.paired && (dead.data?.length ?? 0) > 0 && (
        <div className="bg-white border border-red-200 rounded-xl p-5 space-y-3">
          <h2 className="font-semibold text-red-700">Records the cloud refused ({dead.data!.length})</h2>
          <p className="text-sm text-gray-600">Bills and payments cannot be changed after they are made, so the cloud refuses copies that differ. These stay on this PC and are never lost.</p>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-gray-500"><th>Type</th><th>Record</th><th>Reason</th></tr></thead>
            <tbody>
              {dead.data!.map((d) => (
                <tr key={`${d.entity}-${d.entityId}`} className="border-t"><td className="py-1 pr-2">{d.entity}</td>
                  <td className="py-1 pr-2 font-mono text-xs">{d.entityId.slice(0, 8)}</td><td className="py-1 text-red-600">{d.reason ?? '-'}</td></tr>
              ))}
            </tbody>
          </table>
          <button onClick={() => retry.mutate()} className="px-3 py-2 rounded-lg border text-sm">Try these again</button>
        </div>
      )}

      {s.paired && (
        <div className="bg-white border rounded-xl p-5 space-y-3">
          <h2 className="font-semibold">Daily backup of the cloud copy (kept on this PC)</h2>
          <p className="text-sm text-gray-600">
            Free cloud plans are not a backup. Once a day this PC downloads everything from the cloud and saves it as an encrypted file in
            <code className="mx-1">data/cloud-backups</code>. Write the backup password on paper and keep it safe — without it the files cannot be opened.
          </p>
          {!b.passwordSet && (
            <div className="flex gap-2">
              <input type="password" className="flex-1 border rounded-lg px-3 py-2 text-sm" placeholder="Choose a backup password (8+ characters)"
                     value={backupPw} onChange={(e) => setBackupPw(e.target.value)} />
              <button disabled={backupPw.length < 8 || setPw.isPending} onClick={() => setPw.mutate()} className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm disabled:opacity-50">Save</button>
            </div>
          )}
          {b.passwordSet && (
            <>
              <div className="text-sm">Last backup: <b>{ago(b.lastBackupAt)}</b> {b.lastBackupOk === false && <span className="text-red-600">— failed: {b.lastError}</span>}</div>
              <button onClick={() => backup.mutate()} disabled={backup.isPending} className="px-4 py-2 rounded-lg border text-sm disabled:opacity-50">
                {backup.isPending ? 'Downloading…' : 'Back up now'}
              </button>
              {b.files.length > 0 && (
                <ul className="text-xs text-gray-600 space-y-0.5">
                  {b.files.slice(0, 5).map((f) => <li key={f.name}>{f.name} · {(f.bytes / 1024).toFixed(0)} KB · {ago(f.modifiedAt)}</li>)}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
