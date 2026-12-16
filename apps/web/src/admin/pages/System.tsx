import React, { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { system, type BackupInfo } from '../../lib/api';
import { Button, Modal, Spinner } from '../../components';

const when = (iso: string): string => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const mb = (b: number): string => `${(b / 1024 / 1024).toFixed(1)} MB`;
const KIND: Record<BackupInfo['kind'], string> = { auto: 'Daily (automatic)', manual: 'Back up now', safety: 'Safety copy (before a restore)' };

export default function SystemPage() {
  const qc = useQueryClient();
  const [reconnecting, setReconnecting] = useState(false);
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const [restoreName, setRestoreName] = useState<string | null>(null);

  const upd = useQuery({ queryKey: ['sys-update'], queryFn: system.update, refetchInterval: (q) => (q.state.data?.state === 'updating' || q.state.data?.state === 'downloading' || reconnecting ? 3000 : 60_000), retry: false });
  const backups = useQuery({ queryKey: ['sys-backups'], queryFn: system.backups, retry: false });

  // while RestroBill restarts the screen cannot reach it for a minute: keep asking until it is back
  useEffect(() => { if (upd.isError && reconnecting === false && upd.failureCount > 0) setReconnecting(true); if (upd.isSuccess) setReconnecting(false); }, [upd.isError, upd.isSuccess, upd.failureCount]);

  const check = useMutation({ mutationFn: system.checkUpdate, onSuccess: (s) => { qc.setQueryData(['sys-update'], s); toast.success(s.available ? `Version ${s.available.version} is available` : s.lastCheckError ?? 'You have the newest version'); }, onError: (e: Error) => toast.error(e.message) });
  const apply = useMutation({ mutationFn: system.applyUpdate, onSuccess: () => { setConfirmUpdate(false); setReconnecting(true); toast.success('Updating… RestroBill restarts in a moment.'); qc.invalidateQueries({ queryKey: ['sys-update'] }); }, onError: (e: Error) => { setConfirmUpdate(false); toast.error(e.message); } });
  const backupNow = useMutation({ mutationFn: system.backupNow, onSuccess: () => { toast.success('Backup saved'); qc.invalidateQueries({ queryKey: ['sys-backups'] }); }, onError: (e: Error) => toast.error(e.message) });
  const restore = useMutation({
    mutationFn: (n: string) => system.restore(n),
    onSuccess: (r) => { setRestoreName(null); toast.success(r.restarting ? 'Restoring… RestroBill restarts in a moment.' : 'Backup prepared. Restart RestroBill to finish.'); if (r.restarting) setReconnecting(true); },
    onError: (e: Error) => { setRestoreName(null); toast.error(e.message); },
  });

  const u = upd.data;
  const busy = u?.state === 'updating' || u?.state === 'downloading';

  return (
    <div className="p-6 max-w-3xl space-y-6">
      <h1 className="text-2xl font-bold text-gray-900">System</h1>

      {reconnecting && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl p-4" data-testid="reconnecting">
          <Spinner size={18} /> RestroBill is restarting. This takes about a minute. Please wait…
        </div>
      )}

      <section className="bg-white border rounded-xl p-5 space-y-3" data-testid="update-card">
        <h2 className="font-semibold text-lg">Software update</h2>
        {!u ? <Spinner /> : (
          <>
            <div className="text-sm">You have version <b data-testid="current-version">{u.currentVersion}</b>.</div>
            {u.available ? (
              <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-sm space-y-1" data-testid="update-available">
                <div className="font-semibold">Version {u.available.version} is ready.</div>
                {u.available.notes && <div className="text-gray-700">{u.available.notes}</div>}
              </div>
            ) : (
              <div className="text-sm text-gray-600" data-testid="no-update">{u.lastCheckError ?? 'You have the newest version.'}</div>
            )}
            {u.lastResult && !u.lastResult.ok && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800" data-testid="update-failed">
                The last update to {u.lastResult.to} did not work{u.lastResult.rolledBack ? ' and RestroBill went back to the old version by itself' : ''}. {u.lastResult.reason}
              </div>
            )}
            {u.lastResult?.ok && <div className="text-xs text-gray-500">Last update: {u.lastResult.from} → {u.lastResult.to} on {when(u.lastResult.finishedAt)}.</div>}
            <div className="flex gap-3 flex-wrap">
              <Button variant="secondary" loading={check.isPending} disabled={busy} onClick={() => check.mutate()} data-testid="check-update">Check for updates</Button>
              {u.available && <Button size="lg" disabled={busy || !u.installed} onClick={() => setConfirmUpdate(true)} data-testid="update-now">Update now</Button>}
            </div>
            {!u.installed && <p className="text-xs text-gray-500">Updates work on a PC installed with RestroBill-Setup.exe.</p>}
          </>
        )}
      </section>

      <section className="bg-white border rounded-xl p-5 space-y-3" data-testid="backup-card">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-lg">Backups</h2>
          <Button loading={backupNow.isPending} onClick={() => backupNow.mutate()} data-testid="backup-now">Back up now</Button>
        </div>
        <p className="text-sm text-gray-600">RestroBill saves a backup of your data every day by itself and keeps the last 30. They are stored on this PC in <span className="font-mono">C:\ProgramData\RestroBill\backups</span>. Copy that folder to a pen drive now and then.</p>
        {backups.isLoading ? <Spinner /> : (
          <ul className="divide-y text-sm" data-testid="backup-list">
            {(backups.data ?? []).map((b) => (
              <li key={b.name} className="py-2 flex items-center gap-3" data-testid="backup-row">
                <div className="flex-1"><div className="font-medium">{when(b.createdAt)}</div><div className="text-xs text-gray-500">{KIND[b.kind]} · {mb(b.bytes)}</div></div>
                <Button size="sm" variant="secondary" onClick={() => setRestoreName(b.name)}>Restore</Button>
              </li>
            ))}
            {backups.data?.length === 0 && <li className="py-3 text-gray-500">No backups yet.</li>}
          </ul>
        )}
      </section>

      <Modal open={confirmUpdate} title="Update RestroBill?" onClose={() => setConfirmUpdate(false)}>
        <div className="space-y-3 text-sm">
          <p>RestroBill saves your data, installs version <b>{u?.available?.version}</b> and restarts. This takes about a minute. Staff cannot take orders during that time.</p>
          <p>If the new version does not start, RestroBill goes back to the old version by itself.</p>
          <div className="flex gap-2 justify-end"><Button variant="secondary" onClick={() => setConfirmUpdate(false)}>Not now</Button><Button loading={apply.isPending} data-testid="confirm-update" onClick={() => apply.mutate()}>Update now</Button></div>
        </div>
      </Modal>

      <Modal open={!!restoreName} title="Restore this backup?" onClose={() => setRestoreName(null)}>
        <div className="space-y-3 text-sm">
          <p>Today's data will be <b>replaced</b> by the backup <b>{restoreName}</b>. Anything made after that backup will be gone from the screen. A safety copy of today's data is kept first.</p>
          <div className="flex gap-2 justify-end"><Button variant="secondary" onClick={() => setRestoreName(null)}>Cancel</Button><Button variant="danger" loading={restore.isPending} data-testid="confirm-restore" onClick={() => restoreName && restore.mutate(restoreName)}>Restore</Button></div>
        </div>
      </Modal>
    </div>
  );
}
