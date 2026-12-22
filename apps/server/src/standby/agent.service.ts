import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { PrintingService } from '../modules/printing/printing.service';
import { PrintError } from '../modules/printing/transport';
import { WhatsappService } from '../modules/whatsapp/whatsapp.service';
import { isCloud } from '../cloud/role';
import { StandbyService } from './standby.service';

interface LeasedJob {
  kind: 'print' | 'whatsapp';
  id: string;
  slot?: string | null;
  doc?: unknown;
  mobile?: string;
  text?: string;
}

type Outcome = { outcome: 'done' } | { outcome: 'failed'; reason: string; maybeSent: boolean };

export interface AgentStatus {
  enabled: boolean;
  lastPollAt: string | null;
  lastError: string | null;
  handled: number;
  waitingToReport: number;
}

/**
 * The agent on the shop PC. It takes tickets (and WhatsApp messages) that the cloud made and prints them here.
 *
 * "A ticket comes out at most once" - the order of steps is the whole point:
 *   1. ask for a job (the cloud lends it for 60 seconds; nothing has been sent)
 *   2. get it ready (look up the printer, make the bytes). If this fails nothing was sent: say so.
 *   3. write "started" in the local ledger, THEN tell the cloud "I am about to send" and wait for its 200.
 *      (The cloud answers only after PostgreSQL has it. No 200 -> we do NOT send.)
 *   4. send. 5. write "finished" in the ledger, then tell the cloud (retried until it answers, even after a restart).
 *
 * If this PC dies between 3 and 5 the ledger still says "started" at the next start. We cannot know whether paper came
 * out, so we tell the cloud "check this one" - a person looks - and never print it again by ourselves.
 */
@Injectable()
export class AgentService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Agent');
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private busy = false;
  private handled = 0;
  private lastPollAt: string | null = null;
  private lastError: string | null = null;
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly db: DatabaseService,
    private readonly standby: StandbyService,
    private readonly printing: PrintingService,
    private readonly whatsapp: WhatsappService,
  ) {}

  // ─── ledger (this PC's own memory of what it started) ──────────────────────

  private ledger(id: string, kind: string, state: 'leased' | 'started' | 'finished' | 'reported', detail?: Outcome): void {
    this.db.raw
      .prepare(
        `INSERT INTO agent_ledger(job_id,kind,state,detail,updated_at) VALUES(?,?,?,?,?)
         ON CONFLICT(job_id) DO UPDATE SET state=excluded.state, detail=COALESCE(excluded.detail, agent_ledger.detail), updated_at=excluded.updated_at`,
      )
      .run(id, kind, state, detail ? JSON.stringify(detail) : null, new Date().toISOString());
  }

  private cfgEnabled(): boolean {
    const r = this.db.raw.prepare("SELECT value FROM device_config WHERE key='agent_enabled'").get() as { value: string } | undefined;
    return !r || r.value !== '0';
  }

  setEnabled(on: boolean): void {
    this.db.raw
      .prepare("INSERT INTO device_config(key,value) VALUES('agent_enabled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(on ? '1' : '0');
  }

  status(): AgentStatus {
    const w = this.db.raw.prepare("SELECT COUNT(*) c FROM agent_ledger WHERE state='finished'").get() as { c: number };
    return { enabled: this.cfgEnabled(), lastPollAt: this.lastPollAt, lastError: this.lastError, handled: this.handled, waitingToReport: w.c };
  }

  // ─── start / stop ──────────────────────────────────────────────────────────

  onModuleInit(): void {
    if (isCloud()) return;
    this.recover();
    this.schedule(2500);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** After a crash or restart: anything still "started" may or may not have reached the printer. Never print it again by itself. */
  private recover(): void {
    const rows = this.db.raw.prepare("SELECT job_id, kind FROM agent_ledger WHERE state='started'").all() as { job_id: string; kind: string }[];
    for (const r of rows) {
      this.ledger(r.job_id, r.kind, 'finished', {
        outcome: 'failed', maybeSent: true,
        reason: 'The shop PC was switched off or restarted while this was being sent.',
      });
    }
    if (rows.length) this.logger.warn(`${rows.length} job(s) were in progress when this PC stopped; they will be reported as "check this one".`);
    this.db.raw.prepare("DELETE FROM agent_ledger WHERE state='reported' AND updated_at < ?").run(new Date(Date.now() - 7 * 86400_000).toISOString());
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), ms);
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    let next = parseInt(process.env.AGENT_POLL_MS ?? '2000', 10) || 2000;
    try {
      if (this.cfgEnabled() && this.standby.link()) {
        const did = await this.runOnce();
        this.lastError = null;
        if (did) next = 100; // there may be more waiting
      }
    } catch (e) {
      this.lastError = (e as Error).message;
      next = 10_000;
    }
    this.schedule(next);
  }

  // ─── one round ─────────────────────────────────────────────────────────────

  /** Reports what is still unreported, then asks for one job and does it. Returns true if it handled a job. */
  async runOnce(): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    try {
      await this.reportPending();
      const lease = await this.call('POST', '/api/agent/lease', { kinds: ['print', 'whatsapp'] });
      this.lastPollAt = new Date().toISOString();
      if (!lease.ok) throw new Error(lease.message);
      const job = (lease.body as { job: LeasedJob | null }).job;
      if (!job) return false;
      this.ledger(job.id, job.kind, 'leased');
      this.inFlight.add(job.id);
      try {
        if (job.kind === 'print') await this.doPrint(job); else await this.doWhatsapp(job);
      } finally {
        this.inFlight.delete(job.id);
      }
      this.handled += 1;
      return true;
    } finally {
      this.busy = false;
    }
  }

  private async doPrint(job: LeasedJob): Promise<void> {
    let prepared: { slot: import('@restrobill/shared').PrinterSlot; bytes: Buffer };
    try {
      prepared = await this.printing.prepareForAgent(job.slot ?? null, job.doc);
    } catch (e) {
      // nothing has been sent
      const plain = e instanceof PrintError ? e.plain : `This ticket could not be prepared (${(e as Error).message}).`;
      this.ledger(job.id, 'print', 'finished', { outcome: 'failed', reason: plain, maybeSent: false });
      await this.reportPending();
      return;
    }

    // Tell the cloud first. No 200 -> we do not send.
    const start = await this.call('POST', `/api/agent/jobs/print/${job.id}/start`);
    if (!start.ok) {
      this.ledger(job.id, 'print', 'reported'); // we never sent anything; the cloud will take the job back by itself
      this.logger.warn(`Not printing ${job.id}: the cloud did not confirm the start (${start.message}).`);
      return;
    }
    this.ledger(job.id, 'print', 'started');

    try {
      await this.printing.sendPrepared(prepared.slot, prepared.bytes);
      this.ledger(job.id, 'print', 'finished', { outcome: 'done' });
    } catch (e) {
      const isPrint = e instanceof PrintError;
      this.ledger(job.id, 'print', 'finished', {
        outcome: 'failed',
        reason: isPrint ? e.plain : `The printer did not answer properly (${(e as Error).message}).`,
        maybeSent: isPrint ? e.maybeSent : true,
      });
    }
    await this.reportPending();
  }

  private async doWhatsapp(job: LeasedJob): Promise<void> {
    if (!this.whatsapp.isConnected) {
      this.ledger(job.id, 'whatsapp', 'finished', {
        outcome: 'failed', maybeSent: false,
        reason: 'WhatsApp is not connected on the shop PC. Scan the QR code in Admin, WhatsApp.',
      });
      await this.reportPending();
      return;
    }
    const start = await this.call('POST', `/api/agent/jobs/whatsapp/${job.id}/start`);
    if (!start.ok) { this.ledger(job.id, 'whatsapp', 'reported'); return; }
    this.ledger(job.id, 'whatsapp', 'started');
    try {
      await this.whatsapp.sendDirect(job.mobile ?? '', job.text ?? '');
      this.ledger(job.id, 'whatsapp', 'finished', { outcome: 'done' });
    } catch (e) {
      const msg = (e as Error).message;
      this.ledger(job.id, 'whatsapp', 'finished', { outcome: 'failed', reason: msg, maybeSent: !/not connected/i.test(msg) });
    }
    await this.reportPending();
  }

  // ─── tell the cloud how it went (kept until the cloud has heard it) ────────

  private async reportPending(): Promise<void> {
    const rows = this.db.raw
      .prepare("SELECT job_id, kind, detail FROM agent_ledger WHERE state='finished' ORDER BY updated_at")
      .all() as { job_id: string; kind: string; detail: string | null }[];
    for (const r of rows) {
      if (this.inFlight.has(r.job_id) && !r.detail) continue;
      const o = (r.detail ? JSON.parse(r.detail) : { outcome: 'failed', maybeSent: true, reason: 'Unknown.' }) as Outcome;
      const res = o.outcome === 'done'
        ? await this.call('POST', `/api/agent/jobs/${r.kind}/${r.job_id}/done`)
        : await this.call('POST', `/api/agent/jobs/${r.kind}/${r.job_id}/failed`, { reason: o.reason, maybeSent: o.maybeSent });
      // 2xx: heard. 404/409: the cloud has its own view (for example a person already dealt with it) - stop asking.
      if (res.ok || res.status === 404 || res.status === 409) this.ledger(r.job_id, r.kind, 'reported');
      else break; // cloud unreachable: try again next round, in order
    }
  }

  // ─── http ──────────────────────────────────────────────────────────────────

  private async call(method: 'POST' | 'GET', path: string, body?: unknown): Promise<{ ok: boolean; status: number; body: unknown; message: string }> {
    const link = this.standby.link();
    if (!link) return { ok: false, status: 0, body: null, message: 'not paired' };
    try {
      const res = await fetch(`${link.url}${path}`, {
        method,
        headers: { authorization: `Bearer ${link.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      });
      let json: unknown = null;
      try { json = await res.json(); } catch { /* none */ }
      return { ok: res.ok, status: res.status, body: json, message: (json as { message?: string } | null)?.message ?? `HTTP ${res.status}` };
    } catch (e) {
      return { ok: false, status: 0, body: null, message: `Cannot reach the cloud (${(e as Error).message})` };
    }
  }
}
