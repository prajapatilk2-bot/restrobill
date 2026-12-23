import React, { useEffect, useRef, useState } from 'react';
import { pinProblem } from '@restrobill/shared';
import { approvalsApi, auth, setApprovalHandler, type ApprovalNeed } from '../lib/api';
import { useAuthStore } from '../lib/auth-store';
import { Button, Modal } from './index';

type Answer = Record<string, string> | null;

/**
 * The window that appears when an action needs a manager. Two ways, set by the owner per action:
 *   pin       - a manager types their PIN here, on this screen
 *   approval  - a request goes to the managers' screens; this window waits for the answer
 */
export function ApprovalPrompt() {
  const [need, setNeed] = useState<ApprovalNeed | null>(null);
  const done = useRef<((a: Answer) => void) | null>(null);
  const [approvers, setApprovers] = useState<{ id: string; name: string }[]>([]);
  const [approverId, setApproverId] = useState('');
  const [pin, setPin] = useState('');
  const [reason, setReason] = useState('');
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setApprovalHandler((n) => new Promise<Answer>((resolve) => {
      done.current = resolve;
      setNeed(n); setPin(''); setReason(''); setWaitingFor(null); setStatus(''); setError('');
      if (n.mode === 'pin') {
        // after a wrong PIN the window opens again: keep the manager who was chosen
        approvalsApi.approvers(n.action).then((a) => { setApprovers(a); setApproverId((cur) => (a.some((x) => x.id === cur) ? cur : a[0]?.id ?? '')); }).catch(() => setApprovers([]));
      }
    }));
    return () => setApprovalHandler(null);
  }, []);

  // waiting for a manager to answer from their screen
  useEffect(() => {
    if (!waitingFor) return;
    const t = setInterval(async () => {
      try {
        const a = await approvalsApi.one(waitingFor);
        if (a.status === 'approved') finish({ 'x-approval-id': a.id });
        else if (a.status === 'rejected') { setStatus(`${a.decidedByName ?? 'The manager'} said no${a.note ? `: ${a.note}` : ''}.`); setWaitingFor(null); }
      } catch { /* try again */ }
    }, 1500);
    return () => clearInterval(t);
  }, [waitingFor]);

  const finish = (a: Answer): void => { const d = done.current; done.current = null; setNeed(null); d?.(a); };

  if (!need) return null;

  const ask = async (): Promise<void> => {
    setError('');
    if (!reason.trim()) { setError('Write a reason.'); return; }
    try {
      const r = await approvalsApi.ask({ action: need.action, method: need.method, path: need.path, body: need.body, reason });
      setWaitingFor(r.id);
      setStatus('Waiting for a manager to answer… They see the request in Approvals.');
    } catch (e) { setError((e as Error).message); }
  };

  return (
    <Modal open onTop onClose={() => finish(null)} title="A manager must approve this">
      <div className="space-y-3" data-testid="approval-prompt" data-mode={need.mode}>
        <p className="text-sm text-gray-800" data-testid="approval-message">{need.message}</p>
        {need.mode === 'pin' ? (
          approvers.length === 0 ? (
            <p className="text-sm text-red-700">Nobody else may approve this. Ask the owner to change the rules (Admin, Roles).</p>
          ) : (
            <>
              <label className="block text-sm">Manager
                <select className="mt-1 w-full border rounded-lg px-3 py-2" value={approverId} onChange={(e) => setApproverId(e.target.value)} data-testid="approver">
                  {approvers.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </label>
              <label className="block text-sm">Manager's PIN
                <input type="password" inputMode="numeric" autoComplete="off" className="mt-1 w-full border rounded-lg px-3 py-2 tracking-widest"
                  value={pin} onChange={(e) => setPin(e.target.value)} data-testid="approver-pin" />
              </label>
              <div className="flex gap-2 justify-end">
                <Button variant="secondary" onClick={() => finish(null)}>Cancel</Button>
                <Button onClick={() => finish({ 'x-approver-id': approverId, 'x-approver-pin': pin })} disabled={!pin} data-testid="approve-with-pin">Approve</Button>
              </div>
            </>
          )
        ) : (
          <>
            <label className="block text-sm">Reason (the manager reads this)
              <input className="mt-1 w-full border rounded-lg px-3 py-2" value={reason} onChange={(e) => setReason(e.target.value)} disabled={!!waitingFor} data-testid="approval-reason" />
            </label>
            {status && <p className="text-sm text-amber-800" data-testid="approval-status">{status}</p>}
            <div className="flex gap-2 justify-end">
              <Button variant="secondary" onClick={() => finish(null)}>Cancel</Button>
              {!waitingFor && <Button onClick={ask} data-testid="ask-approval">Ask a manager</Button>}
            </div>
          </>
        )}
        {error && <p className="text-sm text-red-700">{error}</p>}
      </div>
    </Modal>
  );
}

/**
 * After logging in with a PIN that is shorter than the restaurant's rule (an old 4-digit PIN), the person must choose a
 * new one before doing anything else. The old PIN keeps working until then, so nobody is locked out by an update.
 */
export function NewPinGate() {
  const length = useAuthStore((s) => s.newPinLength);
  const pinChanged = useAuthStore((s) => s.pinChanged);
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!length) return null;
  const save = async (): Promise<void> => {
    const problem = pinProblem(pin, length);
    if (problem) { setError(problem); return; }
    if (pin !== pin2) { setError('The two PINs are not the same.'); return; }
    setBusy(true);
    try { await auth.changeMyPin(pin); pinChanged(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal open onTop onClose={() => undefined} title="Please choose a new PIN">
      <div className="space-y-3" data-testid="new-pin-gate">
        <p className="text-sm text-gray-700">PINs now have {length} digits. Choose your new {length}-digit PIN. Your old PIN stops working after this.</p>
        <input type="password" inputMode="numeric" maxLength={length} className="w-full border rounded-lg px-3 py-2" aria-label="Your new PIN" value={pin} onChange={(e) => setPin(e.target.value)} />
        <input type="password" inputMode="numeric" maxLength={length} className="w-full border rounded-lg px-3 py-2" aria-label="Your new PIN again" value={pin2} onChange={(e) => setPin2(e.target.value)} />
        {error && <p className="text-sm text-red-700">{error}</p>}
        <Button className="w-full" onClick={save} loading={busy} data-testid="save-new-pin">Save my new PIN</Button>
      </div>
    </Modal>
  );
}
