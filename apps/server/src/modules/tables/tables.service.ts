import { Injectable, ConflictException, NotFoundException, BadRequestException } from '@nestjs/common';
import * as crypto from 'crypto';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import { HoldsService } from '../catalog/holds.service';
import type { RestaurantTable, TableStatus } from '@restrobill/shared';

interface TableRow {
  id: string;
  name: string;
  capacity: number;
  section: string;
  is_active: number;
  status: TableStatus;
  current_order_id: string | null;
  updated_at: string;
  device_id: string;
}

@Injectable()
export class TablesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly holds: HoldsService,
  ) {}

  /** The tables that are in use (a removed table is kept for the bills made on it, but is not listed). */
  list(): RestaurantTable[] {
    const held = new Map(this.holds.allActive('table').map((h) => [h.targetId, h]));
    return (
      this.db.raw
        .prepare<[], TableRow>('SELECT * FROM restaurant_tables WHERE is_active = 1 ORDER BY section, name')
        .all() as TableRow[]
    ).map((r) => this.map(r, held.get(r.id)));
  }

  /** Every section name in use, for the pick-list. */
  sections(): string[] {
    return (this.db.raw.prepare("SELECT DISTINCT section FROM restaurant_tables WHERE is_active = 1 AND section <> '' ORDER BY section").all() as { section: string }[]).map((r) => r.section);
  }

  getById(id: string): RestaurantTable {
    const row = this.db.raw
      .prepare<[string], TableRow>('SELECT * FROM restaurant_tables WHERE id = ?')
      .get(id) as TableRow | undefined;
    if (!row) throw new NotFoundException(`Table ${id} not found`);
    return this.map(row, this.holds.active('table', id) ?? undefined);
  }

  /** A table that is in use, by name. */
  getByName(name: string): RestaurantTable | null {
    const row = this.db.raw
      .prepare<[string], TableRow>('SELECT * FROM restaurant_tables WHERE name = ? AND is_active = 1')
      .get(name) as TableRow | undefined;
    return row ? this.map(row, this.holds.active('table', row.id) ?? undefined) : null;
  }

  private cleanName(name: string): string {
    const n = String(name ?? '').trim().replace(/\s+/g, ' ');
    if (n.length < 1 || n.length > 40) throw new BadRequestException('A table name must be 1 to 40 letters or numbers.');
    return n;
  }

  private cleanSection(section: string | undefined): string {
    return String(section ?? '').trim().replace(/\s+/g, ' ').slice(0, 30);
  }

  /**
   * Add a table. A table that was removed earlier with the same name is brought back (its old bills stay with it)
   * instead of making a second one.
   */
  create(name: string, capacity: number, section?: string): RestaurantTable {
    const clean = this.cleanName(name);
    const sec = this.cleanSection(section);
    if (this.getByName(clean)) throw new ConflictException(`Table '${clean}' already exists`);
    const old = this.db.raw.prepare('SELECT id FROM restaurant_tables WHERE name = ? AND is_active = 0').get(clean) as { id: string } | undefined;
    const now = new Date().toISOString();
    if (old) {
      this.db.raw
        .prepare(`UPDATE restaurant_tables SET is_active=1, capacity=?, section=?, status='free', current_order_id=NULL, updated_at=? WHERE id=?`)
        .run(capacity, sec, now, old.id);
      return this.getById(old.id);
    }
    const id = crypto.randomUUID();
    this.db.raw
      .prepare(
        `INSERT INTO restaurant_tables(id, name, capacity, section, updated_at, device_id)
         VALUES(?, ?, ?, ?, ?, ?)`,
      )
      .run(id, clean, capacity, sec, now, this.db.deviceId);
    return this.getById(id);
  }

  update(id: string, name: string, capacity: number, section?: string): RestaurantTable {
    const old = this.getById(id);
    const clean = this.cleanName(name);
    const clash = this.getByName(clean);
    if (clash && clash.id !== id) throw new ConflictException(`Table '${clean}' already exists`);
    // a removed table keeps its name for its old bills: take that name only if nobody else holds it
    const removed = this.db.raw.prepare('SELECT id FROM restaurant_tables WHERE name = ? AND is_active = 0 AND id <> ?').get(clean, id) as { id: string } | undefined;
    if (removed) this.db.raw.prepare('UPDATE restaurant_tables SET name = ? WHERE id = ?').run(`${clean} (removed ${removed.id.slice(0, 4)})`, removed.id);
    this.db.raw
      .prepare(`UPDATE restaurant_tables SET name=?, capacity=?, section=?, updated_at=? WHERE id=?`)
      .run(clean, capacity, section === undefined ? old.section : this.cleanSection(section), new Date().toISOString(), id);
    return this.getById(id);
  }

  /**
   * Remove a table from the screens. Only a free table with nothing on it can go; it is kept in the database so that
   * every bill made on it still shows its name, and it comes back if the same name is added again.
   */
  delete(id: string): void {
    const row = this.db.raw
      .prepare<[string], { status: string }>('SELECT status FROM restaurant_tables WHERE id=?')
      .get(id) as { status: string } | undefined;
    if (!row) throw new NotFoundException(`Table ${id} not found`);
    if (row.status !== 'free') throw new ConflictException('Cannot remove a table that has a guest or is being cleaned. Free it first.');
    this.db.raw.prepare('UPDATE restaurant_tables SET is_active = 0, updated_at = ? WHERE id = ?').run(new Date().toISOString(), id);
  }

  setStatus(
    id: string,
    newStatus: TableStatus,
    currentOrderId: string | null,
  ): RestaurantTable {
    const old = this.getById(id);
    const now = new Date().toISOString();
    this.db.raw
      .prepare(
        `UPDATE restaurant_tables SET status=?, current_order_id=?, updated_at=? WHERE id=?`,
      )
      .run(newStatus, currentOrderId, now, id);

    this.events.emit('table.status_changed', {
      tableId: id,
      oldStatus: old.status,
      newStatus,
      currentOrderId,
    });

    return this.getById(id);
  }

  bulkCreate(tables: { name: string; capacity: number }[]): RestaurantTable[] {
    const created: RestaurantTable[] = [];
    for (const t of tables) {
      try {
        created.push(this.create(t.name, t.capacity));
      } catch {
        // skip duplicates
      }
    }
    return created;
  }

  private map(row: TableRow, hold?: { id: string; reason: string; heldByName: string; heldAt: string; releaseAt: string | null }): RestaurantTable {
    return {
      id: row.id,
      name: row.name,
      capacity: row.capacity,
      section: row.section ?? '',
      status: row.status,
      currentOrderId: row.current_order_id,
      hold: hold ? { id: hold.id, reason: hold.reason, heldByName: hold.heldByName, heldAt: hold.heldAt, releaseAt: hold.releaseAt } : null,
      updatedAt: row.updated_at,
    };
  }
}
