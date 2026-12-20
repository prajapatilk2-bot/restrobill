import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { DOC_BUILDERS } from '../modules/sync/sync-entities';
import { SafeStoreService, SafeStoreUnavailable, type SafeDoc } from './safe-store';
import { sealPinHash } from './pin-vault';
import { CLOUD_BUILDERS, isCloudOnly, type CloudOnlyType } from './entities';

interface OutboxRow {
  seq: number;
  entity: string;
  entity_id: string;
  op: 'upsert' | 'delete';
  changed_at: string;
}

/**
 * Moves everything the app has just written in SQLite into the PostgreSQL safe
 * store, and reports whether it got there.
 *
 * The writes themselves are untouched: the triggers created with the sync work
 * already record "this entity changed" in sync_outbox inside the SAME
 * transaction as the change, so nothing can be written without being noticed.
 * This service reads those rows, rebuilds each document from the live tables
 * and hands the batch to PostgreSQL.
 */
@Injectable()
export class CloudFlushService {
  private readonly logger = new Logger('CloudFlush');
  /** Flushes run strictly one after another so the change order is kept. */
  private chain: Promise<void> = Promise.resolve();
  private lastError: string | null = null;
  private lastOkAt: string | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly store: SafeStoreService,
  ) {}

  get status(): { lastError: string | null; lastOkAt: string | null; pending: number } {
    return { lastError: this.lastError, lastOkAt: this.lastOkAt, pending: this.pendingCount() };
  }

  pendingCount(): number {
    if (!this.store.enabled) return 0;
    const r = this.db.raw
      .prepare(`SELECT COUNT(*) c FROM sync_outbox WHERE status='pending'`)
      .get() as { c: number };
    return r.c;
  }

  /**
   * Waits for everything written so far to be durable in PostgreSQL.
   * Throws SafeStoreUnavailable if it is not - the caller must then NOT report
   * success to the user.
   */
  async flushNow(): Promise<void> {
    if (!this.store.enabled) return;
    const run = this.chain.then(() => this.flushOnce());
    // Keep the chain alive even when this flush failed, so a later request can
    // still try; the error is handed to this caller only.
    this.chain = run.catch(() => undefined);
    await run;
  }

  private async flushOnce(): Promise<void> {
    const rows = this.db.raw
      .prepare(
        `SELECT seq, entity, entity_id, op, changed_at
           FROM sync_outbox
          WHERE status='pending'
          ORDER BY seq ASC
          LIMIT 500`,
      )
      .all() as OutboxRow[];
    if (rows.length === 0) return;

    // One document per entity: the builder reads the row as it is now, so only
    // the last change of each entity in this batch matters.
    const latest = new Map<string, OutboxRow>();
    for (const r of rows) latest.set(`${r.entity}:${r.entity_id}`, r);

    const docs: SafeDoc[] = [];
    for (const r of latest.values()) {
      const build = isCloudOnly(r.entity)
        ? CLOUD_BUILDERS[r.entity as CloudOnlyType]
        : (DOC_BUILDERS as Record<string, ((db: typeof this.db.raw, id: string) => Record<string, unknown> | null) | undefined>)[r.entity];
      if (!build) {
        this.logger.warn(`Unknown entity "${r.entity}" in the change log; skipped.`);
        continue;
      }
      const doc = r.op === 'delete' ? null : build(this.db.raw, r.entity_id);
      docs.push({
        type: r.entity,
        id: r.entity_id,
        // A row that has gone from the live tables is a delete even if the
        // change log called it an upsert.
        op: r.op === 'delete' || doc === null ? 'delete' : 'upsert',
        changedAt: r.changed_at,
        doc,
      });
    }

    const lastSeq = rows[rows.length - 1].seq;
    const firstSeq = rows[0].seq;
    try {
      await this.store.putBatch(docs);
      await this.flushPins(docs);
    } catch (e) {
      this.lastError = (e as Error).message;
      this.db.raw
        .prepare(
          `UPDATE sync_outbox SET attempts=attempts+1, last_error=?
            WHERE status='pending' AND seq BETWEEN ? AND ?`,
        )
        .run(this.lastError, firstSeq, lastSeq);
      throw e instanceof SafeStoreUnavailable ? e : new SafeStoreUnavailable(this.lastError);
    }

    this.db.raw
      .prepare(
        `UPDATE sync_outbox SET status='sent', sent_at=?
          WHERE status='pending' AND seq BETWEEN ? AND ?`,
      )
      .run(new Date().toISOString(), firstSeq, lastSeq);
    this.lastError = null;
    this.lastOkAt = new Date().toISOString();

    // More than one batch of changes was waiting (a burst, or a catch-up after
    // PostgreSQL was briefly unreachable): keep going until it is all durable.
    if (rows.length === 500) await this.flushOnce();
  }

  /**
   * Staff PIN hashes travel beside the documents, encrypted, because the user
   * document deliberately leaves pin_hash out. Without this a cloud restart
   * would bring staff back with no PIN at all.
   */
  private async flushPins(docs: SafeDoc[]): Promise<void> {
    const users = docs.filter((d) => d.type === 'user');
    if (users.length === 0) return;

    const gone = users.filter((d) => d.op === 'delete').map((d) => d.id);
    const live = users.filter((d) => d.op === 'upsert').map((d) => d.id);

    const sealed: { userId: string; sealed: string; pinChangedAt: string | null }[] = [];
    for (const id of live) {
      const row = this.db.raw
        .prepare('SELECT pin_hash, pin_changed_at FROM users WHERE id = ?')
        .get(id) as { pin_hash: string; pin_changed_at: string | null } | undefined;
      if (row?.pin_hash) {
        sealed.push({ userId: id, sealed: sealPinHash(row.pin_hash, this.store.pinPepper), pinChangedAt: row.pin_changed_at });
      }
    }
    await this.store.putPinVerifiers(sealed);
    await this.store.deletePinVerifiers(gone);
  }
}
