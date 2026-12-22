import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { DOC_BUILDERS } from '../modules/sync/sync-entities';
import { coreEntity, type CoreEntity } from '../modules/sync/core-entities';
import { ENTITY_SPECS, applyDoc, deleteDoc, insertIfMissing } from './apply-doc';
import { SafeStoreService } from './safe-store';

type Doc = Record<string, unknown>;

export interface UploadDoc { type: string; id: string; op: 'upsert' | 'delete'; changedAt: string; doc: Doc | null }
export interface UploadResult {
  applied: number;
  /** records the cloud already had (same id): nothing was added twice */
  alreadyHad: number;
  /** the same logical order made on both sides: the cloud's copy was kept */
  duplicates: number;
  conflicts: number;
  /** what the PC must take back from the cloud (the cloud's version won, or the PC's duplicate must go) */
  refresh: { type: string; id: string; doc: Doc | null }[];
}

interface PendingConflict {
  entityType: string; entityId: string; kind: 'edit' | 'table' | 'differs' | 'duplicate'; summary: string;
  cloudDoc: Doc | null; pcDoc: Doc | null;
}

/** Order of work: money and tickets first, then tables (which depend on the orders just added), then the rest. */
const RANK: Record<string, number> = { order: 0, kot: 1, bill: 2, payment: 3, table: 4 };
const rank = (t: string): number => RANK[t] ?? 9;

/** Columns that legitimately differ between two copies of the same record and say nothing about its content. */
const NOISE = ['updated_at', 'device_id'];
/** The old printer columns of the settings row describe THIS PC's printer; the cloud has no printer. */
const PC_OWN_SETTINGS = ['printer_type', 'printer_host', 'printer_port', 'printer_width', 'printer_name'];

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Doc;
    return `{${Object.keys(o).filter((k) => !NOISE.includes(k)).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}
const sameContent = (a: Doc | null, b: Doc | null): boolean => stable(a) === stable(b);

/**
 * What the cloud does when the shop PC hands back what it did while the cloud was out of reach.
 *
 *  - Orders, KOTs, bills, payments are ADDED, never edited: the same id means the same record, so it is stored once.
 *    The only things that may change on a record that already exists are the one-way switches (completed, voided,
 *    cancelled item, payment confirmed): once on, they stay on.
 *  - The same order sent twice (the cloud saved it but the answer was lost, so the waiter sent it again to the PC) is
 *    recognised by its idempotency key and kept once.
 *  - A table: the side that holds an open order wins; the other change is shown to the owner.
 *  - Menu, prices, staff, settings: nothing is merged silently. A difference becomes a conflict with BOTH versions kept.
 */
@Injectable()
export class UploadService {
  private readonly logger = new Logger('Upload');

  constructor(
    private readonly db: DatabaseService,
    private readonly store: SafeStoreService,
  ) {}

  async apply(deviceId: string, docs: UploadDoc[]): Promise<UploadResult> {
    const res: UploadResult = { applied: 0, alreadyHad: 0, duplicates: 0, conflicts: 0, refresh: [] };
    const conflicts: PendingConflict[] = [];
    const ordered = [...docs].sort((a, b) => rank(a.type) - rank(b.type));
    const skippedOrders = new Map<string, string>(); // PC order id -> the cloud's order id for the same key

    const raw = this.db.raw;
    // the PC's records point at each other in any order; references are checked at the end, not row by row
    raw.pragma('foreign_keys = OFF');
    try {
      this.db.transaction(() => {
        for (const d of ordered) {
          try {
            this.one(d, res, conflicts, skippedOrders);
          } catch (e) {
            this.logger.warn(`Could not apply ${d.type} ${d.id}: ${(e as Error).message}`);
            conflicts.push({ entityType: d.type, entityId: d.id, kind: 'differs', summary: `This ${d.type} from the shop PC could not be added (${(e as Error).message}).`, cloudDoc: this.cloudDoc(d.type, d.id), pcDoc: d.doc });
          }
        }
      });
    } finally {
      raw.pragma('foreign_keys = ON');
    }

    if (conflicts.length) {
      res.conflicts = await this.store.addConflicts(deviceId, conflicts);
      for (const c of conflicts) {
        // The PC goes back to the cloud's version while the owner decides (the PC's version stays on the Conflicts screen).
        // A duplicate order is taken off the PC. Something that exists only on the PC (a new menu item) stays there untouched:
        // nothing is ever deleted from the PC because the cloud does not know it yet.
        if (c.kind === 'duplicate') res.refresh.push({ type: c.entityType, id: c.entityId, doc: null });
        else if (c.cloudDoc) res.refresh.push({ type: c.entityType, id: c.entityId, doc: c.cloudDoc });
      }
    }
    return res;
  }

  // ─── one record ────────────────────────────────────────────────────────────

  private one(d: UploadDoc, res: UploadResult, conflicts: PendingConflict[], skipped: Map<string, string>): void {
    if (d.op === 'delete' || !d.doc) return; // deleting is not something a PC may do to the cloud's records
    switch (d.type) {
      case 'order': return this.order(d, res, conflicts, skipped);
      case 'kot': return this.kot(d, res, skipped);
      case 'bill': return this.bill(d, res, conflicts, skipped);
      case 'payment': return this.payment(d, res);
      case 'table': return this.table(d, res, conflicts);
      default: {
        const core = coreEntity(d.type);
        if (core && core.merge !== 'edit') return this.addOnly(core, d, res);
        return this.edit(d, res, conflicts);
      }
    }
  }

  private cloudDoc(type: string, id: string): Doc | null {
    const build = (DOC_BUILDERS as Record<string, ((db: unknown, id: string) => Doc | null) | undefined>)[type];
    return build ? build(this.db.raw, id) : null;
  }

  // ─── orders ────────────────────────────────────────────────────────────────

  private order(d: UploadDoc, res: UploadResult, conflicts: PendingConflict[], skipped: Map<string, string>): void {
    const raw = this.db.raw;
    const doc = d.doc as Doc;
    const have = raw.prepare('SELECT id, status FROM orders WHERE id=?').get(d.id) as { id: string; status: string } | undefined;

    if (!have) {
      const same = raw.prepare('SELECT id FROM orders WHERE idempotency_key=?').get(doc.idempotency_key as string) as { id: string } | undefined;
      if (same) {
        // the same order made twice: keep the cloud's, take the PC's copy away from the PC
        skipped.set(d.id, same.id);
        res.duplicates += 1;
        conflicts.push({
          entityType: 'order', entityId: d.id, kind: 'duplicate',
          summary: 'The same order was made on the cloud and on the shop PC (the answer was lost, so it was sent again). The cloud\'s copy was kept; the shop PC\'s copy was dropped. The kitchen may have got two tickets.',
          cloudDoc: this.cloudDoc('order', same.id), pcDoc: doc,
        });
        return;
      }
      applyDoc(raw, 'order', d.id, doc, ENTITY_SPECS, 'replace');
      res.applied += 1;
      return;
    }

    // the cloud has this order: add items it does not know, and apply the one-way switches
    res.alreadyHad += 1;
    for (const it of (doc.items as Doc[] | undefined) ?? []) {
      const known = raw.prepare('SELECT cancelled_at FROM order_items WHERE id=?').get(it.id as string) as { cancelled_at: string | null } | undefined;
      if (!known) {
        insertIfMissing(raw, 'order_items', { ...it, order_id: d.id });
        for (const a of (it.addons as Doc[] | undefined) ?? []) insertIfMissing(raw, 'order_item_addons', { ...a, order_item_id: it.id });
        res.applied += 1;
      } else if (!known.cancelled_at && it.cancelled_at) {
        raw.prepare('UPDATE order_items SET cancelled_at=? WHERE id=? AND cancelled_at IS NULL').run(it.cancelled_at as string, it.id as string);
      }
    }
    if (have.status === 'placed' && (doc.status === 'completed' || doc.status === 'cancelled')) {
      raw.prepare('UPDATE orders SET status=?, updated_at=? WHERE id=? AND status=\'placed\'').run(doc.status as string, (doc.updated_at as string) ?? new Date().toISOString(), d.id);
    }
  }

  // ─── kots ──────────────────────────────────────────────────────────────────

  private kot(d: UploadDoc, res: UploadResult, skipped: Map<string, string>): void {
    const raw = this.db.raw;
    const doc = { ...(d.doc as Doc) };
    const have = raw.prepare('SELECT id, ready_at FROM kots WHERE id=?').get(d.id) as { id: string; ready_at: string | null } | undefined;
    if (!have) {
      // a ticket of a duplicate order belongs to the cloud's copy of that order
      const orderId = doc.order_id as string;
      if (skipped.has(orderId)) doc.order_id = skipped.get(orderId);
      applyDoc(raw, 'kot', d.id, doc, ENTITY_SPECS, 'replace');
      res.applied += 1;
      return;
    }
    res.alreadyHad += 1;
    if (!have.ready_at && doc.ready_at) raw.prepare('UPDATE kots SET ready_at=? WHERE id=? AND ready_at IS NULL').run(doc.ready_at as string, d.id);
  }

  // ─── bills ─────────────────────────────────────────────────────────────────

  private bill(d: UploadDoc, res: UploadResult, conflicts: PendingConflict[], skipped: Map<string, string>): void {
    const raw = this.db.raw;
    const doc = { ...(d.doc as Doc) };
    const have = raw.prepare('SELECT id, status FROM bills WHERE id=?').get(d.id) as { id: string; status: string } | undefined;

    if (!have) {
      const clash = raw.prepare('SELECT id FROM bills WHERE bill_number=?').get(doc.bill_number as string) as { id: string } | undefined;
      if (clash) {
        conflicts.push({ entityType: 'bill', entityId: d.id, kind: 'differs', summary: `Two different bills have the number ${String(doc.bill_number)}. The cloud's was kept; the shop PC's bill was NOT added. Please look at both.`, cloudDoc: this.cloudDoc('bill', clash.id), pcDoc: doc });
        return;
      }
      const orderId = doc.order_id as string | null;
      if (orderId && skipped.has(orderId)) doc.order_id = skipped.get(orderId); // the money must not be lost: it joins the cloud's order
      applyDoc(raw, 'bill', d.id, doc, ENTITY_SPECS, 'replace');
      res.applied += 1;
      return;
    }

    // a bill that exists is NEVER changed, except the one-way "voided"
    res.alreadyHad += 1;
    if (have.status !== 'void' && doc.status === 'void') {
      raw.prepare('UPDATE bills SET status=\'void\', voided_by=?, void_reason=?, voided_at=?, reissued_as_bill_id=? WHERE id=? AND status<>\'void\'')
        .run(doc.voided_by as string, doc.void_reason as string, doc.voided_at as string, (doc.reissued_as_bill_id as string | null) ?? null, d.id);
    }
    for (const a of (doc.audit as Doc[] | undefined) ?? []) insertIfMissing(raw, 'bill_audit', { ...a, bill_id: d.id });
  }

  // ─── payments ──────────────────────────────────────────────────────────────

  private payment(d: UploadDoc, res: UploadResult): void {
    const raw = this.db.raw;
    const doc = d.doc as Doc;
    const have = raw.prepare('SELECT id, status FROM payments WHERE id=?').get(d.id) as { id: string; status: string } | undefined;
    if (!have) { applyDoc(raw, 'payment', d.id, doc, ENTITY_SPECS, 'replace'); res.applied += 1; return; }
    res.alreadyHad += 1;
    if (have.status === 'pending' && doc.status === 'confirmed') {
      raw.prepare('UPDATE payments SET status=\'confirmed\', confirmed_by=?, confirmed_at=?, upi_ref=COALESCE(?, upi_ref) WHERE id=? AND status=\'pending\'')
        .run(doc.confirmed_by as string, doc.confirmed_at as string, (doc.upi_ref as string | null) ?? null, d.id);
    }
    for (const a of (doc.audit as Doc[] | undefined) ?? []) insertIfMissing(raw, 'payment_audit', { ...a, payment_id: d.id });
  }

  // ─── tables: the side that holds an open order wins ────────────────────────

  private table(d: UploadDoc, res: UploadResult, conflicts: PendingConflict[]): void {
    const raw = this.db.raw;
    const doc = d.doc as Doc;
    const have = raw.prepare('SELECT * FROM restaurant_tables WHERE id=?').get(d.id) as Doc | undefined;
    if (!have) {
      const nameClash = raw.prepare('SELECT id FROM restaurant_tables WHERE name=?').get(doc.name as string);
      if (nameClash) {
        conflicts.push({ entityType: 'table', entityId: d.id, kind: 'differs', summary: `A table called ${String(doc.name)} exists on both sides with different ids. The cloud's was kept.`, cloudDoc: null, pcDoc: doc });
        return;
      }
      applyDoc(raw, 'table', d.id, doc, ENTITY_SPECS, 'replace');
      res.applied += 1;
      return;
    }
    if (sameContent(have, doc)) { res.alreadyHad += 1; return; }

    const open = (raw.prepare("SELECT COUNT(*) c FROM orders WHERE table_id=? AND status='placed'").get(d.id) as { c: number }).c;
    if (doc.status === 'free' && open > 0) {
      conflicts.push({
        entityType: 'table', entityId: d.id, kind: 'table',
        summary: `Table ${String(have.name)} was freed on the shop PC, but the cloud still has an open order on it. The cloud's version was kept.`,
        cloudDoc: have, pcDoc: doc,
      });
      return;
    }
    applyDoc(raw, 'table', d.id, doc, ENTITY_SPECS, 'replace');
    res.applied += 1;
  }

  // ─── audit entries, approvals, requests: added, and a decision is filled in once ──

  private addOnly(core: CoreEntity, d: UploadDoc, res: UploadResult): void {
    const raw = this.db.raw;
    const doc = d.doc as Doc;
    const have = raw.prepare(`SELECT * FROM ${core.table} WHERE id=?`).get(d.id) as Doc | undefined;
    if (!have) { insertIfMissing(raw, core.table, doc); res.applied += 1; return; }
    res.alreadyHad += 1;
    const st = core.status;
    if (!st) return;
    if (have[st.column] === st.open && doc[st.column] !== st.open) {
      const cols = [st.column, ...st.fill];
      raw.prepare(`UPDATE ${core.table} SET ${cols.map((c) => `${c}=?`).join(', ')} WHERE id=?`).run(...cols.map((c) => (doc[c] as string | null) ?? null), d.id);
    }
  }

  // ─── menu, staff, settings: never merged silently ──────────────────────────

  private edit(d: UploadDoc, res: UploadResult, conflicts: PendingConflict[]): void {
    let pc = d.doc as Doc;
    if (d.type === 'settings') pc = Object.fromEntries(Object.entries(pc).filter(([k]) => !PC_OWN_SETTINGS.includes(k)));
    let cloud = this.cloudDoc(d.type, d.id);
    if (d.type === 'settings' && cloud) cloud = Object.fromEntries(Object.entries(cloud).filter(([k]) => !PC_OWN_SETTINGS.includes(k)));
    if (cloud && sameContent(cloud, pc)) { res.alreadyHad += 1; return; }
    const what: Record<string, string> = { menu_category: 'menu category', menu_item: 'menu item', user: 'staff member', settings: 'settings' };
    const name = String(pc.name ?? pc.restaurant_name ?? '');
    const core = coreEntity(d.type);
    if (core) what[d.type] = core.label;
    conflicts.push({
      entityType: d.type, entityId: d.id, kind: 'edit',
      summary: cloud
        ? `The ${what[d.type] ?? d.type}${name ? ` "${name}"` : ''} was changed on the shop PC while the cloud was out of reach. Nothing was changed on the cloud. Choose which version to keep.`
        : `A ${what[d.type] ?? d.type}${name ? ` "${name}"` : ''} was added on the shop PC while the cloud was out of reach. It is not on the cloud yet. Add it or leave it out.`,
      cloudDoc: cloud, pcDoc: pc,
    });
  }

  /** The owner chose "use the shop PC's version": write it into the cloud now. */
  useVersion(type: string, id: string, doc: Doc): void {
    const raw = this.db.raw;
    raw.pragma('foreign_keys = OFF');
    try {
      this.db.transaction(() => {
        if (type === 'settings') {
          // keep the cloud's own printer columns
          const cur = raw.prepare('SELECT * FROM restaurant_settings WHERE id=1').get() as Doc | undefined;
          for (const k of PC_OWN_SETTINGS) if (cur && k in cur) (doc as Doc)[k] = cur[k];
        }
        if (type === 'user') {
          const exists = raw.prepare('SELECT 1 FROM users WHERE id=?').get(id);
          if (!exists) throw new Error('A new staff member from the shop PC cannot be added without a PIN. Add them in Staff on the cloud instead.');
          applyDoc(raw, 'user', id, doc, ENTITY_SPECS, 'upsert');
          return;
        }
        applyDoc(raw, type, id, doc, ENTITY_SPECS, type === 'settings' ? 'upsert' : 'replace');
      });
    } finally {
      raw.pragma('foreign_keys = ON');
    }
  }

  /** Used when a conflict says "remove". */
  removeRecord(type: string, id: string): void { deleteDoc(this.db.raw, type, id); }
}
