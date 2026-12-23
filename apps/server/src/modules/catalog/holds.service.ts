import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import type { Hold } from '@restrobill/shared';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../access/audit.service';
import { OpsConfigService } from './ops-config.service';
import type { JwtPayload } from '../auth/auth.service';

interface Row {
  id: string; kind: string; target_id: string; target_name: string; reason: string; held_by: string; held_at: string;
  release_at: string | null; status: string; released_by: string | null; released_at: string | null; release_note: string | null;
  held_by_name: string | null; released_by_name: string | null;
}

/**
 * Keeping a table or a whole service (takeaway, delivery, Swiggy, Zomato) back for a while.
 *
 * A hold lifts itself when its time is up. That is worked out from the clock every time somebody asks, so nothing has to
 * run in the background and a hold can never get stuck because a timer was missed (for example while the PC was off).
 */
@Injectable()
export class HoldsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly rules: OpsConfigService,
  ) {}

  private select(): string {
    return `SELECT h.*, u.name held_by_name, r.name released_by_name FROM holds h
              LEFT JOIN users u ON u.id = h.held_by LEFT JOIN users r ON r.id = h.released_by`;
  }

  private map(r: Row): Hold {
    const expired = r.status === 'active' && !!r.release_at && Date.parse(r.release_at) <= Date.now();
    return {
      id: r.id, kind: r.kind as Hold['kind'], targetId: r.target_id, targetName: r.target_name, reason: r.reason,
      heldBy: r.held_by, heldByName: r.held_by_name ?? 'Somebody', heldAt: r.held_at, releaseAt: r.release_at,
      status: expired ? 'expired' : (r.status as Hold['status']),
      releasedBy: r.released_by, releasedByName: r.released_by_name, releasedAt: r.released_at,
    };
  }

  /** A table the owner uses (name and whether it is free), straight from the database. */
  tableInfo(id: string): { name: string; status: string } {
    const t = this.db.raw.prepare('SELECT name, status FROM restaurant_tables WHERE id = ? AND is_active = 1').get(id) as { name: string; status: string } | undefined;
    if (!t) throw new NotFoundException('That table does not exist.');
    return t;
  }

  /** The hold that is in force right now on this table or service, or null. */
  active(kind: 'table' | 'service', targetId: string): Hold | null {
    const row = this.db.raw
      .prepare(`${this.select()} WHERE h.kind=? AND h.target_id=? AND h.status='active' AND (h.release_at IS NULL OR h.release_at > ?)
                 ORDER BY h.held_at DESC LIMIT 1`)
      .get(kind, targetId, new Date().toISOString()) as Row | undefined;
    return row ? this.map(row) : null;
  }

  /** Every hold in force right now, one lookup, for a screen that lists them all. */
  allActive(kind?: 'table' | 'service'): Hold[] {
    const rows = this.db.raw
      .prepare(`${this.select()} WHERE h.status='active' AND (h.release_at IS NULL OR h.release_at > ?) ${kind ? 'AND h.kind = ?' : ''} ORDER BY h.held_at DESC`)
      .all(...(kind ? [new Date().toISOString(), kind] : [new Date().toISOString()])) as Row[];
    return rows.map((r) => this.map(r));
  }

  /** The most recent holds, in force or not, so the owner can see what happened. */
  history(limit = 50): Hold[] {
    return (this.db.raw.prepare(`${this.select()} ORDER BY h.held_at DESC LIMIT ?`).all(limit) as Row[]).map((r) => this.map(r));
  }

  private get(id: string): Hold {
    const row = this.db.raw.prepare(`${this.select()} WHERE h.id=?`).get(id) as Row | undefined;
    if (!row) throw new NotFoundException('That hold does not exist.');
    return this.map(row);
  }

  /**
   * Put a table or a service on hold. `name` is what people call it. `minutes` overrides the shop's default time
   * (0 = until somebody lifts it).
   */
  place(actor: JwtPayload, input: { kind: 'table' | 'service'; targetId: string; name: string; reason?: string; minutes?: number }): Hold {
    const rules = this.rules.holds();
    if (input.kind === 'table' && !rules.tables) throw new ConflictException('Holding tables is switched off in Admin → Tables and holds.');
    if (input.kind === 'service' && !rules.services) throw new ConflictException('Holding services is switched off in Admin → Tables and holds.');
    const reason = String(input.reason ?? '').trim().slice(0, 120);
    if (rules.reasonRequired && !reason) throw new BadRequestException('Say why it is being held.');
    if (this.active(input.kind, input.targetId)) throw new ConflictException(`${input.name} is already on hold.`);

    let minutes = input.minutes === undefined ? rules.autoReleaseMinutes : Math.round(Number(input.minutes));
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440) throw new BadRequestException('A hold can last 0 to 1440 minutes (0 = until somebody lifts it).');
    const now = new Date();
    const releaseAt = minutes > 0 ? new Date(now.getTime() + minutes * 60_000).toISOString() : null;

    const id = crypto.randomUUID();
    this.audit.with(
      () => {
        // an earlier hold whose time ran out is closed properly, so the history shows how each one ended
        this.db.raw
          .prepare(`UPDATE holds SET status='released', released_by=?, released_at=release_at, release_note='Time ran out' WHERE kind=? AND target_id=? AND status='active'`)
          .run(actor.sub, input.kind, input.targetId);
        this.db.raw
          .prepare(`INSERT INTO holds(id,kind,target_id,target_name,reason,held_by,held_at,release_at,status,device_id) VALUES(?,?,?,?,?,?,?,?,'active',?)`)
          .run(id, input.kind, input.targetId, input.name, reason, actor.sub, now.toISOString(), releaseAt, this.db.deviceId);
      },
      () => ({
        user: actor, action: input.kind === 'table' ? 'table.hold' : 'service.hold', entity: input.kind === 'table' ? 'table' : 'order_type', entityId: input.targetId,
        summary: `Put ${input.name} on hold${releaseAt ? ` until ${releaseAt}` : ''}`,
        before: { held: false }, after: { held: true, releaseAt }, reason: reason || null,
      }),
    );
    return this.get(id);
  }

  release(actor: JwtPayload, kind: 'table' | 'service', targetId: string, name: string, note?: string): Hold {
    const h = this.active(kind, targetId);
    if (!h) throw new ConflictException(`${name} is not on hold.`);
    const now = new Date().toISOString();
    this.audit.with(
      () => this.db.raw
        .prepare(`UPDATE holds SET status='released', released_by=?, released_at=?, release_note=? WHERE id=? AND status='active'`)
        .run(actor.sub, now, String(note ?? '').trim().slice(0, 120) || null, h.id),
      () => ({
        user: actor, action: kind === 'table' ? 'table.hold' : 'service.hold', entity: kind === 'table' ? 'table' : 'order_type', entityId: targetId,
        summary: `Lifted the hold on ${name}`, before: { held: true, reason: h.reason }, after: { held: false }, reason: note?.trim() || null,
      }),
    );
    return this.get(h.id);
  }
}
