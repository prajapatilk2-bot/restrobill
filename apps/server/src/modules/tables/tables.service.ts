import { Injectable, ConflictException, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import type { RestaurantTable, TableStatus } from '@restrobill/shared';

interface TableRow {
  id: string;
  name: string;
  capacity: number;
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
  ) {}

  list(): RestaurantTable[] {
    return (
      this.db.raw
        .prepare<[], TableRow>('SELECT * FROM restaurant_tables ORDER BY name')
        .all() as TableRow[]
    ).map(this.map);
  }

  getById(id: string): RestaurantTable {
    const row = this.db.raw
      .prepare<[string], TableRow>('SELECT * FROM restaurant_tables WHERE id = ?')
      .get(id) as TableRow | undefined;
    if (!row) throw new NotFoundException(`Table ${id} not found`);
    return this.map(row);
  }

  getByName(name: string): RestaurantTable | null {
    const row = this.db.raw
      .prepare<[string], TableRow>('SELECT * FROM restaurant_tables WHERE name = ?')
      .get(name) as TableRow | undefined;
    return row ? this.map(row) : null;
  }

  create(name: string, capacity: number): RestaurantTable {
    if (this.getByName(name)) throw new ConflictException(`Table '${name}' already exists`);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db.raw
      .prepare(
        `INSERT INTO restaurant_tables(id, name, capacity, updated_at, device_id)
         VALUES(?, ?, ?, ?, ?)`,
      )
      .run(id, name, capacity, now, this.db.deviceId);
    return this.getById(id);
  }

  update(id: string, name: string, capacity: number): RestaurantTable {
    this.db.raw
      .prepare(`UPDATE restaurant_tables SET name=?, capacity=?, updated_at=? WHERE id=?`)
      .run(name, capacity, new Date().toISOString(), id);
    return this.getById(id);
  }

  delete(id: string): void {
    const row = this.db.raw
      .prepare<[string], { status: string }>('SELECT status FROM restaurant_tables WHERE id=?')
      .get(id) as { status: string } | undefined;
    if (!row) throw new NotFoundException(`Table ${id} not found`);
    if (row.status !== 'free') throw new ConflictException('Cannot delete an occupied or cleaning table');
    this.db.raw.prepare('DELETE FROM restaurant_tables WHERE id=?').run(id);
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

  private map(row: TableRow): RestaurantTable {
    return {
      id: row.id,
      name: row.name,
      capacity: row.capacity,
      status: row.status,
      currentOrderId: row.current_order_id,
      updatedAt: row.updated_at,
    };
  }
}
