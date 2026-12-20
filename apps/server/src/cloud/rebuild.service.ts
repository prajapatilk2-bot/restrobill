import { Injectable, Logger } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import type { SyncEntityType } from '@restrobill/shared';
import { DatabaseService } from '../database/database.service';
import { SafeStoreService } from './safe-store';
import { applyDoc, resetColumnCache } from './apply-doc';
import { openPinHash } from './pin-vault';

/**
 * Tables that hold restaurant data owned by the safe store. Cleared before a
 * rebuild so the working copy ends up exactly matching PostgreSQL: anything
 * that PostgreSQL never confirmed is gone, which is what the 503 answer from
 * the durability barrier already told the user.
 *
 * Children are listed before their parents.
 */
const OWNED_TABLES = [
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
    const report: RebuildReport = { documents: 0, pins: 0, withoutPin: [], skipped: [] };
    const raw = this.db.raw;
    resetColumnCache();

    // The user document deliberately carries no pin_hash (so a PIN never
    // travels in an entity document or an owner report), but users.pin_hash is
    // NOT NULL. So the PIN is put back as part of writing the user row - not
    // afterwards, or the row could not be written at all and everything that
    // points at that user would break.
    const pinByUser = new Map<string, string>();
    for (const p of pins) {
      // A wrong PIN_PEPPER must stop the cloud, not quietly lock out all staff.
      pinByUser.set(p.userId, openPinHash(p.sealed, this.store.pinPepper));
    }

    // Order of documents follows the order they were written, but a bill can
    // still refer to a row that arrives later in the same batch, so foreign
    // keys are checked once at COMMIT instead of row by row.
    raw.pragma('defer_foreign_keys = ON');
    this.db.transaction(() => {
      // Capture is off while rebuilding: these writes are what PostgreSQL
      // already has, so they must not be queued to be written back.
      raw.prepare('UPDATE sync_flags SET paired=0 WHERE id=1').run();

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
            const hash = pinByUser.get(d.id);
            if (hash) {
              report.pins += 1;
            } else {
              // No stored PIN: keep the staff member, but with a PIN nobody can
              // type. The owner gives them a new one in Admin.
              report.withoutPin.push(String(doc.name ?? d.id));
            }
            doc = { ...doc, pin_hash: hash ?? unusablePinHash() };
          }
          applyDoc(raw, d.type as SyncEntityType, d.id, doc);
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
      raw.prepare('UPDATE sync_flags SET paired=1 WHERE id=1').run();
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

/**
 * A real bcrypt hash of a random secret: valid in shape, so the login code
 * behaves normally, but no PIN anyone can type will ever match it.
 */
function unusablePinHash(): string {
  return bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 8);
}
