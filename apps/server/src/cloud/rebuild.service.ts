import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { SafeStoreService } from './safe-store';
import { applyDoc, resetColumnCache } from './apply-doc';
import { ALL_SPECS } from './entities';
import { CORE_ENTITIES, CORE_CHILDREN } from '../modules/sync/core-entities';
import * as bcrypt from 'bcryptjs';
import { openPinHash, unusablePinHash, PinVaultError } from './pin-vault';

/**
 * Tables that hold restaurant data owned by the safe store. Cleared before a
 * rebuild so the working copy ends up exactly matching PostgreSQL: anything
 * that PostgreSQL never confirmed is gone, which is what the 503 answer from
 * the durability barrier already told the user.
 *
 * Children are listed before their parents.
 */
export const OWNED_TABLES = [
  ...CORE_ENTITIES.map((e) => e.table),
  ...Object.values(CORE_CHILDREN).flat().map((c) => c.table),
  'whatsapp_queue',
  'print_jobs',
  'printer_setup',
  'payment_audit',
  'payments',
  'bill_audit',
  'bill_items',
  'bills',
  'kot_items',
  'kots',
  'order_item_addons',
  'order_items',
  'orders',
  'menu_variants',
  'menu_addons',
  'menu_items',
  'menu_categories',
  'restaurant_tables',
  'users',
];

/**
 * restaurant_settings is deliberately NOT cleared. The migrations seed its one
 * row (id = 1), and a brand new cloud with an empty safe store must keep that
 * row or the app has no settings at all. When the safe store does hold a
 * settings document it simply replaces the row.
 */

export interface RebuildReport {
  documents: number;
  pins: number;
  /** the stored PINs could not be opened and the owner asked for a reset: every PIN was reset (see docs/DEPLOY_CLOUD.md) */
  pinsReset: boolean;
  /** Staff whose PIN was not in the safe store; they must be given a new one. */
  withoutPin: string[];
  skipped: { type: string; id: string; reason: string }[];
}

@Injectable()
export class CloudRebuildService {
  private readonly logger = new Logger('CloudRebuild');

  constructor(
    private readonly db: DatabaseService,
    private readonly store: SafeStoreService,
  ) {}

  /**
   * Replaces the working copy with what PostgreSQL holds. Runs before the
   * server starts answering, so a request is never served from an empty or
   * half-filled copy.
   */
  async rebuild(): Promise<RebuildReport> {
    const docs = await this.store.readAll();
    const pins = await this.store.readPinVerifiers();
    const report: RebuildReport = { documents: 0, pins: 0, pinsReset: false, withoutPin: [], skipped: [] };
    const raw = this.db.raw;
    resetColumnCache();

    // The user document deliberately carries no pin_hash (so a PIN never
    // travels in an entity document or an owner report), but users.pin_hash is
    // NOT NULL. So the PIN is put back as part of writing the user row - not
    // afterwards, or the row could not be written at all and everything that
    // points at that user would break.
    const pinByUser = new Map<string, { hash: string; changedAt: string | null }>();
    try {
      for (const p of pins) {
        pinByUser.set(p.userId, { hash: openPinHash(p.sealed, this.store.pinPepper), changedAt: p.pinChangedAt });
      }
    } catch (e) {
      if (!(e instanceof PinVaultError)) throw e;
      // The stored PINs cannot be opened with this PIN_PEPPER: it is not the one they were saved with (or it was lost).
      // Normally this STOPS the cloud: quietly locking everybody out would be worse. The owner can choose, on purpose, to
      // throw the old PINs away: set RESET_STAFF_PINS=yes together with a NEW PIN_PEPPER. Then the admin gets the default
      // PIN 0000 back (the first login needs the setup key) and everybody else must be given a new PIN.
      // If the secret is the right one, RESET_STAFF_PINS is ignored, so leaving it switched on does no harm.
      if ((process.env.RESET_STAFF_PINS ?? '').trim().toLowerCase() !== 'yes') {
        throw new PinVaultError(
          `${e.message} If the old secret is lost for good, you can start again on purpose: in Render add RESET_STAFF_PINS = yes ` +
            'and type a NEW PIN_PEPPER. Every staff PIN is then reset (the admin gets 0000 again and needs the setup key).',
        );
      }
      pinByUser.clear();
      report.pinsReset = true;
      this.logger.warn('RESET_STAFF_PINS=yes: the stored staff PINs could not be opened and are being thrown away. The admin PIN is 0000 again.');
    }

    // Order of documents follows the order they were written, but a bill can
    // still refer to a row that arrives later in the same batch, so foreign
    // keys are checked once at COMMIT instead of row by row.
    raw.pragma('defer_foreign_keys = ON');
    this.db.transaction(() => {
      // Capture is off while rebuilding: these writes are what PostgreSQL
      // already has, so they must not be queued to be written back.
      raw.prepare('UPDATE sync_flags SET paired=0, cloud_primary=0, core_capture=0, maintenance=1 WHERE id=1').run();

      for (const t of OWNED_TABLES) {
        try {
          raw.prepare(`DELETE FROM ${t}`).run();
        } catch (e) {
          this.logger.warn(`Could not clear ${t}: ${(e as Error).message}`);
        }
      }

      for (const d of docs) {
        if (!d.doc) continue;
        try {
          let doc = d.doc;
          if (d.type === 'user') {
            const known = pinByUser.get(d.id);
            if (report.pinsReset) {
              // start again: the admin can log in with 0000 + the setup key; nobody else can until given a new PIN
              doc = { ...doc, pin_hash: doc.role === 'admin' ? bcrypt.hashSync('0000', 10) : unusablePinHash(), pin_changed_at: null };
              if (doc.role !== 'admin') report.withoutPin.push(String(doc.name ?? d.id));
              applyDoc(raw, d.type, d.id, doc, ALL_SPECS);
              report.documents += 1;
              continue;
            }
            const hash = known?.hash;
            if (known) {
              report.pins += 1;
            } else {
              // No stored PIN: keep the staff member, but with a PIN nobody can
              // type. The owner gives them a new one in Admin.
              report.withoutPin.push(String(doc.name ?? d.id));
            }
            doc = { ...doc, pin_hash: hash ?? unusablePinHash(), pin_changed_at: known?.changedAt ?? null };
          }
          applyDoc(raw, d.type, d.id, doc, ALL_SPECS);
          report.documents += 1;
        } catch (e) {
          report.skipped.push({ type: d.type, id: d.id, reason: (e as Error).message });
        }
      }

      // Say exactly which row is wrong rather than letting COMMIT fail with a
      // bare "FOREIGN KEY constraint failed".
      const bad = raw.pragma('foreign_key_check') as
        { table: string; rowid: number; parent: string; fkid: number }[];
      if (bad.length > 0) {
        const first = bad.slice(0, 5)
          .map((b) => `${b.table} row ${b.rowid} -> missing ${b.parent}`)
          .join('; ');
        throw new Error(
          `The rebuild would leave ${bad.length} row(s) pointing at something that is not there: ${first}`,
        );
      }

      // Everything in the working copy is already durable, so start the change
      // log clean and turn capture back on for real work.
      raw.prepare('DELETE FROM sync_outbox').run();
      raw.prepare('UPDATE sync_flags SET paired=1, cloud_primary=1, core_capture=1, maintenance=0 WHERE id=1').run();
    });

    if (report.skipped.length > 0) {
      this.logger.warn(`${report.skipped.length} document(s) could not be rebuilt; see the cloud log.`);
      for (const s of report.skipped.slice(0, 10)) {
        this.logger.warn(`  ${s.type} ${s.id}: ${s.reason}`);
      }
    }
    if (report.withoutPin.length > 0) {
      this.logger.warn(
        `No stored PIN for: ${report.withoutPin.join(', ')}. ` +
          'They cannot log in until the owner sets a new PIN in Admin.',
      );
    }
    this.logger.log(
      `Working copy rebuilt from the safe store: ${report.documents} document(s), ${report.pins} staff PIN(s).`,
    );
    return report;
  }
}
