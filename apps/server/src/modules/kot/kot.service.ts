import { kotSeries } from '../../cloud/series';
import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import { PrintingService } from '../printing/printing.service';
import { PrinterSetupService } from '../printing/printer-setup.service';
import { SettingsService } from '../settings/settings.service';
import { BillingConfigService } from '../catalog/billing-config.service';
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
  waiter_name: string; kot_number: number; kot_series: string; is_cancel: number; is_update: number; is_reprint: number;
  reason: string | null;
  printed_at: string | null; ready_at: string | null; created_at: string; device_id: string;
}
interface KotItemRow {
  id: string; kot_id: string; order_item_id: string; item_name: string;
  variant_name: string | null; quantity: number; instructions: string | null;
  course: number; priority: number; device_id: string;
}
interface OrderItemAddonRow { addon_name: string; quantity: number; }

@Injectable()
export class KotService implements OnModuleInit {
  private readonly logger = new Logger(KotService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly printing: PrintingService,
    private readonly printerSetup: PrinterSetupService,
    private readonly settings: SettingsService,
    private readonly config: BillingConfigService,
  ) {}

  onModuleInit(): void {
    // Wire domain events → KOT generation
    this.events.on<OrderPlacedPayload>('order.placed', (e) => this.onOrderPlaced(e));
    this.events.on<OrderItemAddedPayload>('order.item_added', (e) => this.onItemsAdded(e));
    this.events.on<OrderItemCancelledPayload>('order.item_cancelled', (e) => this.onItemsCancelled(e));
  }

  private async onOrderPlaced(event: DomainEvent<OrderPlacedPayload>): Promise<void> {
    const { orderId } = event.payload;
    try {
      const items = this.getActiveItemIds(orderId);
      if (items.length === 0) return;
      await this.createKot(orderId, items, false);
    } catch (err) {
      this.logger.error(`KOT creation failed for order ${orderId}: ${(err as Error).message}`);
    }
  }

  private async onItemsAdded(event: DomainEvent<OrderItemAddedPayload>): Promise<void> {
    const { orderId, orderItemIds } = event.payload;
    if (orderItemIds.length === 0) return;
    await this.createKot(orderId, orderItemIds, false);
  }

  private async onItemsCancelled(event: DomainEvent<OrderItemCancelledPayload>): Promise<void> {
    const { orderId, orderItemIds, reason } = event.payload;
    if (orderItemIds.length === 0) return;
    await this.createKot(orderId, orderItemIds, true, reason);
  }

  async createKot(orderId: string, itemIds: string[], isCancel: boolean, reason?: string): Promise<KotTicket> {
    // Get order info
    const orderRow = this.db.raw
      .prepare<[string], { table_id: string | null; waiter_user_id: string; order_type: string; covers: number }>(
        'SELECT table_id, waiter_user_id, order_type, covers FROM orders WHERE id=?',
      )
      .get(orderId) as { table_id: string | null; waiter_user_id: string; order_type: string; covers: number } | undefined;
    if (!orderRow) throw new Error(`Order ${orderId} not found`);

    const waiterRow = this.db.raw
      .prepare<[string], { name: string; staff_code: string }>('SELECT name, staff_code FROM users WHERE id=?')
      .get(orderRow.waiter_user_id) as { name: string; staff_code: string } | undefined;

    // A ticket that adds items to an order the kitchen already has says UPDATE, so nothing is cooked twice.
    const earlier = this.db.raw
      .prepare<[string], { n: number }>("SELECT COUNT(*) n FROM kots WHERE order_id=? AND is_cancel=0")
      .get(orderId) as { n: number };
    const isUpdate = !isCancel && earlier.n > 0;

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
          `INSERT INTO kots(id,order_id,table_id,table_name,waiter_name,kot_number,kot_series,is_cancel,is_update,
            is_reprint,reason,created_at,device_id)
           VALUES(?,?,?,?,?,?,?,?,?,0,?,?,?)`,
        )
        .run(
          kotId, orderId, orderRow.table_id, tableRow?.name ?? null,
          waiterRow?.name ?? 'Unknown', kotNumber, kotSeries(this.db), isCancel ? 1 : 0, isUpdate ? 1 : 0,
          reason?.trim() || null, now, this.db.deviceId,
        );

      for (const itemId of itemIds) {
        type ItemRow = { item_name: string; variant_name: string | null; quantity: number; instructions: string | null; course: number; priority: number };
        const item = this.db.raw
          .prepare<[string], ItemRow>(
            'SELECT menu_item_name item_name, variant_name, quantity, instructions, course, priority FROM order_items WHERE id=?',
          )
          .get(itemId) as ItemRow | undefined;

        if (!item) continue;
        this.db.raw
          .prepare(
            `INSERT INTO kot_items(id,kot_id,order_item_id,item_name,variant_name,quantity,instructions,course,priority,device_id)
             VALUES(?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            crypto.randomUUID(), kotId, itemId,
            item.item_name, item.variant_name, item.quantity, item.instructions,
            item.course ?? 0, item.priority ?? 0, this.db.deviceId,
          );
      }
    });

    const ticket = this.getKot(kotId);

    // Print: one ticket per printer. Lines of a menu category that belongs to a station go to that station's printer.
    // Fire-and-forget the print queueing so that the KOT creation and stock deduction are not blocked by printer issues.
    this.queuePrints(ticket, false).catch((err) => {
      this.logger.error(`Failed to queue print for KOT ${kotId}: ${(err as Error).message}`);
    });
    this.db.raw.prepare(`UPDATE kots SET printed_at=? WHERE id=?`).run(now, kotId);

    this.events.emit('kot.created', { kotId, orderId, isCancel, printJobId: '' });
    this.logger.log(`KOT ${kotNumber} created for order ${orderId} (cancel=${isCancel})`);

    return ticket;
  }

  /**
   * Running KOT number for the restaurant's day: 1, 2, 3 … and back to 1 the next day.
   * Called inside the KOT transaction; SQLite runs one writer at a time, so two KOTs never share a number.
   */
  private nextDailyKotNumber(nowIso: string): number {
    // each series counts on its own, so the standby PC's numbers start again from 1 as "L1"
    return takeNextKotNumber(this.db.raw, `${kotSeries(this.db)}${kotDayKey(nowIso, this.settings.get().timezone)}`);
  }

  async reprintKot(kotId: string): Promise<void> {
    const ticket = this.getKot(kotId);
    this.db.raw.prepare(`UPDATE kots SET is_reprint=1 WHERE id=?`).run(kotId);
    await this.queuePrints({ ...ticket, isReprint: true }, true);
  }

  /** Splits the KOT by kitchen station and queues one print job per printer. Returns the first job id. */
  private async queuePrints(ticket: KotTicket, reprint: boolean): Promise<string> {
    const groups = new Map<string, { stationName: string | null; items: KotItem[] }>();
    for (const item of ticket.items) {
      const cat = this.db.raw
        .prepare<[string], { category_id: string }>(
          'SELECT mi.category_id FROM order_items oi JOIN menu_items mi ON mi.id = oi.menu_item_id WHERE oi.id=?',
        )
        .get(item.orderItemId) as { category_id: string } | undefined;
      const st = cat ? this.printerSetup.stationForCategory(cat.category_id) : undefined;
      const key = st ? `station:${st.id}` : 'kitchen';
      if (!groups.has(key)) groups.set(key, { stationName: st?.name ?? null, items: [] });
      groups.get(key)!.items.push(item);
    }
    if (groups.size === 0) groups.set('kitchen', { stationName: null, items: [] });

    const shop = this.printing.shop();
    let first = '';
    for (const [key, g] of groups) {
      const job = await this.printing.queueDoc(key, 'kot', ticket.id, {
        kind: 'kot', shop, kot: { ...ticket, items: g.items }, stationName: g.stationName, reprint,
      });
      if (!first) first = job.id;
    }
    return first;
  }

  // ─── Kitchen screen ───────────────────────────────────────────────────────

  /** Tickets the kitchen has not marked "Ready" yet (last 24 hours), oldest first. */
  listOpen(): KotTicket[] {
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    return (
      this.db.raw.prepare<[string], KotRow>('SELECT * FROM kots WHERE ready_at IS NULL AND created_at >= ? ORDER BY created_at, rowid').all(since) as KotRow[]
    ).map(this.mapKot.bind(this));
  }

  markReady(kotId: string): KotTicket {
    this.getKot(kotId);
    this.db.raw.prepare(`UPDATE kots SET ready_at=? WHERE id=? AND ready_at IS NULL`).run(new Date().toISOString(), kotId);
    this.events.emit('kot.ready', { kotId });
    return this.getKot(kotId);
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
        quantity: ki.quantity, instructions: ki.instructions,
        course: ki.course ?? 0, priority: (ki.priority ?? 0) === 1, addons,
      };
    });

    // the order this ticket belongs to: the kind of order, how many people, and the waiter's short code
    const order = this.db.raw
      .prepare<[string], { order_type: string; covers: number; staff_code: string | null }>(
        `SELECT o.order_type, o.covers, u.staff_code FROM orders o LEFT JOIN users u ON u.id = o.waiter_user_id WHERE o.id = ?`,
      )
      .get(row.order_id) as { order_type: string; covers: number; staff_code: string | null } | undefined;

    return {
      id: row.id, orderId: row.order_id, tableId: row.table_id,
      tableName: row.table_name, waiterName: row.waiter_name,
      kotNumber: row.kot_number, kotSeries: row.kot_series || undefined, isCancel: Boolean(row.is_cancel),
      isUpdate: Boolean(row.is_update), isReprint: Boolean(row.is_reprint),
      // the kitchen sees the owner's own word for it ("Dine-in", "Parcel"), not the id
      orderType: this.config.orderType(order?.order_type ?? 'dine_in')?.name ?? order?.order_type ?? '',
      waiterCode: order?.staff_code ?? '', covers: order?.covers ?? 0,
      reason: row.reason ?? null,
      printedAt: row.printed_at, readyAt: row.ready_at,
      createdAt: row.created_at, items,
    };
  }
}
