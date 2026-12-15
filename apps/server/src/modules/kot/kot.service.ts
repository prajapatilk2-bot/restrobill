import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import { PrintingService } from '../printing/printing.service';
import { SettingsService } from '../settings/settings.service';
import { EscPosBuilder } from '../printing/escpos';
import type { KotTicket, KotItem, DomainEvent } from '@restrobill/shared';
import type { OrderPlacedPayload, OrderItemAddedPayload, OrderItemCancelledPayload } from '@restrobill/shared';

/** The restaurant's calendar day (in its own timezone) as YYYY-MM-DD. */
export function kotDayKey(nowIso: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(nowIso));
  } catch {
    return nowIso.slice(0, 10);
  }
}

/** Next running number for that day (1 for the first KOT of a new day). */
export function takeNextKotNumber(
  raw: { prepare(sql: string): { get(...a: unknown[]): unknown; run(...a: unknown[]): unknown } },
  dayKey: string,
): number {
  const key = `kot_${dayKey}`;
  const row = raw.prepare('SELECT current_value FROM sequences WHERE key=?').get(key) as { current_value: number } | undefined;
  const next = (row?.current_value ?? 0) + 1;
  if (row) raw.prepare('UPDATE sequences SET current_value=? WHERE key=?').run(next, key);
  else raw.prepare('INSERT INTO sequences(key,current_value) VALUES(?,?)').run(key, next);
  return next;
}

interface KotRow {
  id: string; order_id: string; table_id: string | null; table_name: string | null;
  waiter_name: string; kot_number: number; is_cancel: number; is_reprint: number;
  printed_at: string | null; created_at: string; device_id: string;
}
interface KotItemRow {
  id: string; kot_id: string; order_item_id: string; item_name: string;
  variant_name: string | null; quantity: number; instructions: string | null; device_id: string;
}
interface OrderItemAddonRow { addon_name: string; quantity: number; }

@Injectable()
export class KotService implements OnModuleInit {
  private readonly logger = new Logger(KotService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly printing: PrintingService,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    // Wire domain events → KOT generation
    this.events.on<OrderPlacedPayload>('order.placed', (e) => this.onOrderPlaced(e));
    this.events.on<OrderItemAddedPayload>('order.item_added', (e) => this.onItemsAdded(e));
    this.events.on<OrderItemCancelledPayload>('order.item_cancelled', (e) => this.onItemsCancelled(e));
  }

  private async onOrderPlaced(event: DomainEvent<OrderPlacedPayload>): Promise<void> {
    const { orderId } = event.payload;
    const items = this.getActiveItemIds(orderId);
    if (items.length === 0) return;
    await this.createKot(orderId, items, false);
  }

  private async onItemsAdded(event: DomainEvent<OrderItemAddedPayload>): Promise<void> {
    const { orderId, orderItemIds } = event.payload;
    if (orderItemIds.length === 0) return;
    await this.createKot(orderId, orderItemIds, false);
  }

  private async onItemsCancelled(event: DomainEvent<OrderItemCancelledPayload>): Promise<void> {
    const { orderId, orderItemIds } = event.payload;
    if (orderItemIds.length === 0) return;
    await this.createKot(orderId, orderItemIds, true);
  }

  async createKot(orderId: string, itemIds: string[], isCancel: boolean): Promise<KotTicket> {
    // Get order info
    const orderRow = this.db.raw
      .prepare<[string], { table_id: string | null; waiter_user_id: string }>('SELECT table_id, waiter_user_id FROM orders WHERE id=?')
      .get(orderId) as { table_id: string | null; waiter_user_id: string } | undefined;
    if (!orderRow) throw new Error(`Order ${orderId} not found`);

    const waiterRow = this.db.raw
      .prepare<[string], { name: string }>('SELECT name FROM users WHERE id=?')
      .get(orderRow.waiter_user_id) as { name: string } | undefined;

    const tableRow = orderRow.table_id
      ? (this.db.raw.prepare<[string], { name: string }>('SELECT name FROM restaurant_tables WHERE id=?').get(orderRow.table_id) as { name: string } | undefined)
      : undefined;

    const kotId = crypto.randomUUID();
    const now = new Date().toISOString();
    let kotNumber = 0;

    this.db.transaction(() => {
      kotNumber = this.nextDailyKotNumber(now);
      this.db.raw
        .prepare(
          `INSERT INTO kots(id,order_id,table_id,table_name,waiter_name,kot_number,is_cancel,is_reprint,created_at,device_id)
           VALUES(?,?,?,?,?,?,?,0,?,?)`,
        )
        .run(
          kotId, orderId, orderRow.table_id, tableRow?.name ?? null,
          waiterRow?.name ?? 'Unknown', kotNumber, isCancel ? 1 : 0, now, this.db.deviceId,
        );

      for (const itemId of itemIds) {
        const item = this.db.raw
          .prepare<[string], { item_name: string; variant_name: string | null; quantity: number; instructions: string | null }>(
            'SELECT menu_item_name item_name, variant_name, quantity, instructions FROM order_items WHERE id=?',
          )
          .get(itemId) as { item_name: string; variant_name: string | null; quantity: number; instructions: string | null } | undefined;

        if (!item) continue;
        this.db.raw
          .prepare(
            `INSERT INTO kot_items(id,kot_id,order_item_id,item_name,variant_name,quantity,instructions,device_id)
             VALUES(?,?,?,?,?,?,?,?)`,
          )
          .run(
            crypto.randomUUID(), kotId, itemId,
            item.item_name, item.variant_name, item.quantity, item.instructions, this.db.deviceId,
          );
      }
    });

    const ticket = this.getKot(kotId);

    // Build ESC/POS and queue print job
    const bytes = this.buildKotBytes(ticket);
    const printJob = await this.printing.queueJob('kot', kotId, { kotId, isCancel }, bytes);

    this.db.raw.prepare(`UPDATE kots SET printed_at=? WHERE id=?`).run(now, kotId);

    this.events.emit('kot.created', { kotId, orderId, isCancel, printJobId: printJob.id });
    this.logger.log(`KOT ${kotNumber} created for order ${orderId} (cancel=${isCancel})`);

    return ticket;
  }

  /**
   * Running KOT number for the restaurant's day: 1, 2, 3 … and back to 1 the next day.
   * Called inside the KOT transaction; SQLite runs one writer at a time, so two KOTs never share a number.
   */
  private nextDailyKotNumber(nowIso: string): number {
    return takeNextKotNumber(this.db.raw, kotDayKey(nowIso, this.settings.get().timezone));
  }

  async reprintKot(kotId: string): Promise<void> {
    const ticket = this.getKot(kotId);
    const bytes = this.buildKotBytes(ticket, true);
    this.db.raw.prepare(`UPDATE kots SET is_reprint=1 WHERE id=?`).run(kotId);
    await this.printing.queueJob('kot', kotId, { kotId, isReprint: true }, bytes);
  }

  getKot(kotId: string): KotTicket {
    const row = this.db.raw
      .prepare<[string], KotRow>('SELECT * FROM kots WHERE id=?')
      .get(kotId) as KotRow | undefined;
    if (!row) throw new Error(`KOT ${kotId} not found`);
    return this.mapKot(row);
  }

  listKots(orderId: string): KotTicket[] {
    return (
      this.db.raw.prepare<[string], KotRow>('SELECT * FROM kots WHERE order_id=? ORDER BY created_at, rowid').all(orderId) as KotRow[]
    ).map(this.mapKot.bind(this));
  }

  private getActiveItemIds(orderId: string): string[] {
    return (
      this.db.raw
        .prepare<[string], { id: string }>('SELECT id FROM order_items WHERE order_id=? AND cancelled_at IS NULL')
        .all(orderId) as { id: string }[]
    ).map((r) => r.id);
  }

  private buildKotBytes(ticket: KotTicket, isReprint = false): Buffer {
    const s = this.settings.get();
    const b = new EscPosBuilder(s.printerWidth);

    if (isReprint || ticket.isReprint) {
      b.boldCenter('*** REPRINT ***').lf();
    }
    if (ticket.isCancel) {
      b.boldCenter('=== CANCEL KOT ===').lf();
    } else {
      b.boldCenter('--- KOT ---').lf();
    }

    b.boldCenter(`KOT #${ticket.kotNumber}`).lf();

    if (ticket.tableName) {
      b.twoCol('Table:', ticket.tableName);
    } else {
      b.line('TAKEAWAY');
    }
    b.twoCol('Waiter:', ticket.waiterName);
    b.twoCol('Time:', new Date(ticket.createdAt).toLocaleTimeString('en-IN', { timeZone: s.timezone }));
    b.divider();

    for (const item of ticket.items) {
      const name = item.variantName ? `${item.itemName} (${item.variantName})` : item.itemName;
      b.bold(`${item.quantity}x ${name}`);
      if (item.instructions) b.line(`  > ${item.instructions}`);
      for (const addon of item.addons) {
        b.line(`  + ${addon.qty}x ${addon.name}`);
      }
    }

    b.divider().cut();
    return b.get();
  }

  private mapKot(row: KotRow): KotTicket {
    const items = (
      this.db.raw.prepare<[string], KotItemRow>('SELECT * FROM kot_items WHERE kot_id=? ORDER BY rowid').all(row.id) as KotItemRow[]
    ).map((ki): KotItem => {
      const addons = (
        this.db.raw.prepare<[string], OrderItemAddonRow>(
          'SELECT addon_name, quantity FROM order_item_addons WHERE order_item_id=?',
        ).all(ki.order_item_id) as OrderItemAddonRow[]
      ).map((a) => ({ name: a.addon_name, qty: a.quantity }));

      return {
        id: ki.id, kotId: ki.kot_id, orderItemId: ki.order_item_id,
        itemName: ki.item_name, variantName: ki.variant_name,
        quantity: ki.quantity, instructions: ki.instructions, addons,
      };
    });

    return {
      id: row.id, orderId: row.order_id, tableId: row.table_id,
      tableName: row.table_name, waiterName: row.waiter_name,
      kotNumber: row.kot_number, isCancel: Boolean(row.is_cancel),
      isReprint: Boolean(row.is_reprint), printedAt: row.printed_at,
      createdAt: row.created_at, items,
    };
  }
}
