import { Injectable, Logger, ConflictException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { EventsService } from '../modules/events/events.service';
import { WhatsappService } from '../modules/whatsapp/whatsapp.service';

export type AgentKind = 'print' | 'whatsapp';

// The times can be shortened through the environment so the tests do not have to wait minutes. The defaults are the real ones.
const ms = (name: string, fallback: number): number => parseInt(process.env[name] ?? '', 10) || fallback;
/** How long an agent may hold a job it has NOT started. Nothing was sent, so giving it to someone else is safe. */
export const LEASE_MS = ms('AGENT_LEASE_MS', 60_000);
/** How long a job may stay "printing" before we stop trusting it. After this a person must look (never printed again by itself). */
export const PRINTING_MS = ms('AGENT_PRINTING_MS', 5 * 60_000);
/** After a failure that sent nothing, wait this long before the job is handed out again (a broken printer must not be hammered). */
export const RETRY_AFTER_MS = ms('AGENT_RETRY_AFTER_MS', 15_000);
const WA_MAX_ATTEMPTS = 5;

export interface LeasedJob {
  kind: AgentKind;
  id: string;
  /** print only */
  slot?: string | null;
  type?: string;
  label?: string | null;
  doc?: unknown;
  /** whatsapp only */
  mobile?: string;
  text?: string;
}

interface PrintRow {
  id: string; type: string; reference_id: string; status: string; payload: string; attempts: number;
  slot: string | null; label: string | null; agent_state: string; leased_by: string | null; lease_until: string | null;
}
interface WaRow {
  id: string; bill_id: string; mobile: string; type: string; status: string; attempts: number;
  agent_state: string; leased_by: string | null; lease_until: string | null;
}

/**
 * The cloud's side of the print / WhatsApp agent.
 *
 * Every job is in exactly ONE hand at a time, and a job is only ever given out again when we can prove nothing was sent:
 *
 *   waiting --lease--> leased --start--> printing --done--> finished
 *                        |                  |
 *             (lease runs out)      (agent says "failed, nothing was sent")  -> waiting
 *                        v                  (agent says "I may have sent it") -> check   (a person must look)
 *                     waiting               (nobody answers for 5 minutes)    -> check
 *
 * `start` is answered only AFTER the cloud has written "printing" to PostgreSQL (the durability barrier), and the agent
 * sends bytes only after it got that answer. So if the cloud is replaced at the worst moment, the rebuilt cloud still
 * knows the job was started and will never print it again by itself.
 *
 * Everything runs on the cloud's single working copy with synchronous SQLite statements, so two agents asking at the
 * same moment can never get the same job.
 */
@Injectable()
export class AgentQueueService {
  private readonly logger = new Logger('AgentQueue');

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly whatsapp: WhatsappService,
  ) {}

  private now(): Date { return new Date(); }
  private iso(ms: number): string { return new Date(this.now().getTime() + ms).toISOString(); }

  // ─── lease ─────────────────────────────────────────────────────────────────

  lease(deviceId: string, kinds: AgentKind[]): LeasedJob | null {
    this.sweep();
    const raw = this.db.raw;
    const now = this.now().toISOString();

    if (kinds.includes('print')) {
      const row = raw
        .prepare(
          `SELECT * FROM print_jobs
            WHERE agent_state='waiting' AND status IN ('queued','failed') AND browser=0
              AND (lease_until IS NULL OR lease_until < ?)
            ORDER BY created_at, id LIMIT 1`,
        )
        .get(now) as PrintRow | undefined;
      if (row) {
        raw.prepare(`UPDATE print_jobs SET agent_state='leased', leased_by=?, lease_until=? WHERE id=? AND agent_state='waiting'`)
          .run(deviceId, this.iso(LEASE_MS), row.id);
        const payload = JSON.parse(row.payload) as { doc?: unknown };
        return { kind: 'print', id: row.id, slot: row.slot, type: row.type, label: row.label, doc: payload.doc };
      }
    }

    if (kinds.includes('whatsapp')) {
      const row = raw
        .prepare(
          `SELECT * FROM whatsapp_queue
            WHERE agent_state='waiting' AND status='queued' AND attempts < ?
              AND (lease_until IS NULL OR lease_until < ?)
            ORDER BY created_at, id LIMIT 1`,
        )
        .get(WA_MAX_ATTEMPTS, now) as WaRow | undefined;
      if (row) {
        raw.prepare(`UPDATE whatsapp_queue SET agent_state='leased', leased_by=?, lease_until=? WHERE id=? AND agent_state='waiting'`)
          .run(deviceId, this.iso(LEASE_MS), row.id);
        return {
          kind: 'whatsapp', id: row.id, mobile: row.mobile,
          text: this.whatsapp.buildText(row.bill_id, row.type as 'bill' | 'receipt'),
        };
      }
    }
    return null;
  }

  // ─── start: "I am about to send" ───────────────────────────────────────────

  start(kind: AgentKind, id: string, deviceId: string): void {
    const t = this.table(kind);
    const row = this.get(kind, id);
    if (row.agent_state !== 'leased' || row.leased_by !== deviceId) {
      throw new ConflictException('This job is not leased to you any more. Do not send it.');
    }
    if (!row.lease_until || new Date(row.lease_until).getTime() < this.now().getTime()) {
      throw new ConflictException('Your hold on this job ran out. Do not send it.');
    }
    this.db.raw
      .prepare(
        `UPDATE ${t} SET agent_state='printing', lease_until=?, attempts=attempts+1${kind === 'print' ? ", status='printing'" : ''}
          WHERE id=? AND agent_state='leased' AND leased_by=?`,
      )
      .run(this.iso(PRINTING_MS), id, deviceId);
  }

  // ─── done ──────────────────────────────────────────────────────────────────

  done(kind: AgentKind, id: string, deviceId: string): void {
    const row = this.get(kind, id);
    if (row.leased_by !== deviceId) throw new ConflictException('This job belongs to another device.');
    // Accepted even from "check": the agent knows for certain that it finished, which beats our timer.
    if (!['leased', 'printing', 'check'].includes(row.agent_state)) return; // already finished: telling us twice is fine
    const now = this.now().toISOString();
    if (kind === 'print') {
      const r = row as PrintRow;
      this.db.raw
        .prepare(`UPDATE print_jobs SET status='done', agent_state='', completed_at=?, last_error=NULL, lease_until=NULL WHERE id=?`)
        .run(now, id);
      this.events.emit('print_job.done', { printJobId: id, type: r.type as 'kot' | 'bill' | 'test', referenceId: r.reference_id });
    } else {
      const r = row as WaRow;
      this.db.raw
        .prepare(`UPDATE whatsapp_queue SET status='sent', agent_state='', sent_at=?, last_error=NULL, lease_until=NULL WHERE id=?`)
        .run(now, id);
      this.events.emit('whatsapp.sent', { queueItemId: id, billId: r.bill_id, mobile: r.mobile, type: r.type as 'bill' | 'receipt' });
    }
  }

  // ─── failed ────────────────────────────────────────────────────────────────

  /**
   * `maybeSent` = the agent cannot rule out that something reached the printer / WhatsApp. Then a person must decide:
   * printing it again by itself could waste paper (or message a customer twice).
   */
  failed(kind: AgentKind, id: string, deviceId: string, reason: string, maybeSent: boolean): void {
    const row = this.get(kind, id);
    if (row.leased_by !== deviceId) throw new ConflictException('This job belongs to another device.');
    if (!['leased', 'printing'].includes(row.agent_state)) return;
    const msg = reason.slice(0, 400);

    if (kind === 'print') {
      if (maybeSent) {
        this.db.raw
          .prepare(`UPDATE print_jobs SET agent_state='check', status='failed', last_error=?, lease_until=NULL WHERE id=?`)
          .run(`CHECK THIS ONE: ${msg} It may or may not be on paper. Look at the printer, then press Print again only if it is missing.`, id);
      } else {
        this.db.raw
          .prepare(`UPDATE print_jobs SET agent_state='waiting', status='failed', last_error=?, leased_by=NULL, lease_until=? WHERE id=?`)
          .run(msg, this.iso(RETRY_AFTER_MS), id);
      }
      this.events.emit('print_job.failed', { printJobId: id, error: msg, slot: (row as PrintRow).slot ?? 'kitchen' });
    } else {
      const r = row as WaRow;
      if (maybeSent) {
        this.db.raw
          .prepare(`UPDATE whatsapp_queue SET agent_state='check', status='failed', last_error=?, lease_until=NULL WHERE id=?`)
          .run(`CHECK THIS ONE: ${msg} The message may or may not have been sent.`, id);
      } else {
        const giveUp = r.attempts >= WA_MAX_ATTEMPTS;
        this.db.raw
          .prepare(`UPDATE whatsapp_queue SET agent_state=?, status=?, last_error=?, leased_by=NULL, lease_until=? WHERE id=?`)
          .run(giveUp ? '' : 'waiting', giveUp ? 'failed' : 'queued', msg, giveUp ? null : this.iso(RETRY_AFTER_MS), id);
      }
    }
  }

  // ─── a person presses "Print again" ────────────────────────────────────────

  /** Puts a job back in the queue on purpose. Only a human action may do this for a job in "check". */
  requeue(kind: AgentKind, id: string): void {
    const t = this.table(kind);
    this.db.raw
      .prepare(
        `UPDATE ${t} SET agent_state='waiting', leased_by=NULL, lease_until=NULL, last_error=NULL,
                status='queued' WHERE id=? AND status<>'${kind === 'print' ? 'done' : 'sent'}'`,
      )
      .run(id);
  }

  // ─── time runs out ─────────────────────────────────────────────────────────

  /**
   * Leases that ran out. Nothing was sent for a "leased" job, so it simply goes back. A "printing" job whose agent
   * went silent is NOT given out again: it becomes "check".
   */
  sweep(): number {
    const now = this.now().toISOString();
    let changed = 0;
    for (const t of ['print_jobs', 'whatsapp_queue']) {
      changed += this.db.raw
        .prepare(`UPDATE ${t} SET agent_state='waiting', leased_by=NULL, lease_until=NULL WHERE agent_state='leased' AND lease_until < ?`)
        .run(now).changes;
      const check = t === 'print_jobs'
        ? `UPDATE print_jobs SET agent_state='check', status='failed', lease_until=NULL,
             last_error='CHECK THIS ONE: the shop PC started this ticket and then went quiet. It may or may not be on paper. Look at the printer, then press Print again only if it is missing.'
           WHERE agent_state='printing' AND lease_until < ?`
        : `UPDATE whatsapp_queue SET agent_state='check', status='failed', lease_until=NULL,
             last_error='CHECK THIS ONE: the shop PC started this message and then went quiet. It may or may not have been sent.'
           WHERE agent_state='printing' AND lease_until < ?`;
      changed += this.db.raw.prepare(check).run(now).changes;
    }
    if (changed > 0) this.logger.warn(`${changed} agent job(s) timed out and were put back or flagged "check this one".`);
    return changed;
  }

  // ─── numbers for the Admin screen / health ─────────────────────────────────

  summary(): { printWaiting: number; printCheck: number; whatsappWaiting: number; whatsappCheck: number; oldestWaitingSec: number | null } {
    const c = (sql: string): number => (this.db.raw.prepare(sql).get() as { c: number }).c;
    const oldest = this.db.raw
      .prepare(`SELECT MIN(created_at) m FROM print_jobs WHERE agent_state IN ('waiting','leased') AND status IN ('queued','failed') AND browser=0`)
      .get() as { m: string | null };
    return {
      printWaiting: c(`SELECT COUNT(*) c FROM print_jobs WHERE agent_state IN ('waiting','leased','printing')`),
      printCheck: c(`SELECT COUNT(*) c FROM print_jobs WHERE agent_state='check'`),
      whatsappWaiting: c(`SELECT COUNT(*) c FROM whatsapp_queue WHERE agent_state IN ('waiting','leased','printing')`),
      whatsappCheck: c(`SELECT COUNT(*) c FROM whatsapp_queue WHERE agent_state='check'`),
      oldestWaitingSec: oldest.m ? Math.max(0, Math.round((Date.now() - new Date(oldest.m).getTime()) / 1000)) : null,
    };
  }

  // ─── helpers ───────────────────────────────────────────────────────────────

  private table(kind: AgentKind): string {
    return kind === 'print' ? 'print_jobs' : 'whatsapp_queue';
  }

  private get(kind: AgentKind, id: string): PrintRow & WaRow {
    const row = this.db.raw.prepare(`SELECT * FROM ${this.table(kind)} WHERE id=?`).get(id) as (PrintRow & WaRow) | undefined;
    if (!row) throw new NotFoundException('No such job.');
    return row;
  }
}
