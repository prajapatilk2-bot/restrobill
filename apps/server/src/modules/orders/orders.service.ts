import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import { TablesService } from '../tables/tables.service';
import { BillingConfigService } from '../catalog/billing-config.service';
import { HoldsService } from '../catalog/holds.service';
import type { Order, OrderItem, OrderItemAddon, OrderType } from '@restrobill/shared';

// ─── Row types ───────────────────────────────────────────────────────────────

interface OrderRow {
  id: string; table_id: string | null; order_type: string; status: string;
  waiter_user_id: string; customer_name: string | null; customer_mobile: string | null;
  idempotency_key: string; notes: string | null; covers: number;
  created_at: string; updated_at: string; device_id: string;
}
interface OrderItemRow {
  id: string; order_id: string; menu_item_id: string; menu_item_name: string;
  menu_item_price: number; variant_id: string | null; variant_name: string | null;
  variant_price_delta: number; quantity: number; instructions: string | null;
  cgst_rate: number; sgst_rate: number; cancelled_at: string | null;
  course: number; priority: number;
  created_at: string; device_id: string;
}
interface OrderItemAddonRow {
  id: string; order_item_id: string; addon_id: string; addon_name: string;
  addon_price: number; quantity: number; device_id: string;
}

export interface AddItemInput {
  menuItemId: string;
  menuItemName: string;
  menuItemPrice: number;
  variantId?: string;
  variantName?: string;
  variantPriceDelta?: number;
  quantity: number;
  instructions?: string;
  cgstRate: number;
  sgstRate: number;
  /** 1 = starters, 2 = main, 3 = sweet (0 = not set) */
  course?: number;
  /** send this one to the kitchen first */
  priority?: boolean;
  addons?: { addonId: string; addonName: string; addonPrice: number; quantity: number }[];
}

export interface PlaceOrderInput {
  idempotencyKey: string;
  tableId?: string;
  orderType: OrderType;
  waiterUserId: string;
  customerName?: string;
  customerMobile?: string;
  notes?: string;
  /** how many people are eating */
  covers?: number;
  items: AddItemInput[];
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly tables: TablesService,
    private readonly config: BillingConfigService,
    private readonly holds: HoldsService,
  ) {}

  // ─── Place order (idempotent) ─────────────────────────────────────────────

  placeOrder(input: PlaceOrderInput): Order {
    // Idempotency: return existing order if key matches
    const existing = this.db.raw
      .prepare<[string], OrderRow>('SELECT * FROM orders WHERE idempotency_key=?')
      .get(input.idempotencyKey) as OrderRow | undefined;

    if (existing) {
      this.logger.debug(`Idempotency hit: ${input.idempotencyKey}`);
      return this.getOrder(existing.id);
    }

    if (input.items.length === 0) {
      throw new BadRequestException('Order must have at least one item');
    }
    // the kind of order must be one the owner has switched on and not put on hold
    const type = this.config.usableOrderType(input.orderType ?? 'dine_in');
    if (type.needsTable && !input.tableId) throw new BadRequestException(`${type.name} orders need a table.`);
    if (!type.needsTable && input.tableId) throw new BadRequestException(`${type.name} orders are not for a table.`);
    if (input.tableId) this.assertTableTakesOrders(input.tableId);

    const orderId = crypto.randomUUID();
    const now = new Date().toISOString();

    this.db.transaction(() => {
      this.db.raw
        .prepare(
          `INSERT INTO orders(id,table_id,order_type,status,waiter_user_id,
            customer_name,customer_mobile,idempotency_key,notes,covers,created_at,updated_at,device_id)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          orderId, input.tableId ?? null, input.orderType, 'placed',
          input.waiterUserId, input.customerName ?? null, input.customerMobile ?? null,
          input.idempotencyKey, input.notes ?? null, Math.max(0, Math.min(99, Math.round(input.covers ?? 0))),
          now, now, this.db.deviceId,
        );

      this.insertOrderItems(orderId, input.items, now);

      // Update table status
      if (input.tableId) {
        this.db.raw
          .prepare(`UPDATE restaurant_tables SET status='occupied', current_order_id=?, updated_at=? WHERE id=?`)
          .run(orderId, now, input.tableId);
      }

      // Outbox
      this.events.emit('order.placed', {
        orderId,
        tableId: input.tableId ?? null,
        orderType: input.orderType,
        waiterUserId: input.waiterUserId,
      });
    });

    this.logger.log(`Order placed: ${orderId}`);
    return this.getOrder(orderId);
  }

  // ─── Add items to existing order ─────────────────────────────────────────

  addItems(orderId: string, items: AddItemInput[]): Order {
    const order = this.getOrder(orderId);
    if (order.status !== 'placed') {
      throw new ConflictException(`Cannot add items to an order in status '${order.status}'`);
    }

    if (items.length === 0) throw new BadRequestException('No items provided');

    const now = new Date().toISOString();
    const newItemIds: string[] = [];

    this.db.transaction(() => {
      newItemIds.push(...this.insertOrderItems(orderId, items, now));
      this.db.raw
        .prepare(`UPDATE orders SET updated_at=? WHERE id=?`)
        .run(now, orderId);
      this.events.emit('order.item_added', { orderId, orderItemIds: newItemIds });
    });

    return this.getOrder(orderId);
  }

  // ─── Cancel items ─────────────────────────────────────────────────────────

  cancelItems(orderId: string, itemIds: string[], reason?: string): Order {
    const order = this.getOrder(orderId);
    if (order.status !== 'placed') {
      throw new ConflictException(`Cannot cancel items in status '${order.status}'`);
    }

    if (!Array.isArray(itemIds) || itemIds.length === 0) throw new BadRequestException('No items chosen to cancel');
    for (const itemId of itemIds) {
      const it = order.items.find((i) => i.id === itemId);
      if (!it) throw new BadRequestException('That item is not part of this order');
      if (it.cancelledAt) throw new ConflictException('That item is already cancelled');
      const onBill = this.db.raw
        .prepare(
          `SELECT 1 FROM bill_items bi JOIN bills b ON b.id = bi.bill_id
           WHERE bi.order_item_id=? AND b.status <> 'void' LIMIT 1`,
        )
        .get(itemId);
      if (onBill) throw new ConflictException('This item is already on a bill. Void the bill first.');
    }

    const now = new Date().toISOString();
    this.db.transaction(() => {
      for (const itemId of itemIds) {
        this.db.raw
          .prepare(`UPDATE order_items SET cancelled_at=? WHERE id=? AND order_id=?`)
          .run(now, itemId, orderId);
      }
      this.db.raw.prepare(`UPDATE orders SET updated_at=? WHERE id=?`).run(now, orderId);
      this.events.emit('order.item_cancelled', { orderId, orderItemIds: itemIds, reason: reason?.trim() || undefined });
    });

    return this.getOrder(orderId);
  }

  // ─── Complete / cancel order ──────────────────────────────────────────────

  completeOrder(orderId: string): Order {
    const order = this.getOrder(orderId);
    if (order.status === 'completed') return order;

    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.raw.prepare(`UPDATE orders SET status='completed', updated_at=? WHERE id=?`).run(now, orderId);
      if (order.tableId) {
        // Another order may still be running on this table (e.g. placed after the bill was made).
        const stillOpen = this.db.raw
          .prepare<[string], { id: string }>(
            `SELECT id FROM orders WHERE table_id=? AND status IN ('placed','served') ORDER BY created_at DESC LIMIT 1`,
          )
          .get(order.tableId) as { id: string } | undefined;
        if (stillOpen) {
          this.db.raw
            .prepare(`UPDATE restaurant_tables SET status='occupied', current_order_id=?, updated_at=? WHERE id=?`)
            .run(stillOpen.id, now, order.tableId);
        } else {
          this.db.raw
            .prepare(`UPDATE restaurant_tables SET status='cleaning', current_order_id=NULL, updated_at=? WHERE id=?`)
            .run(now, order.tableId);
          this.events.emit('table.status_changed', {
            tableId: order.tableId,
            oldStatus: 'occupied',
            newStatus: 'cleaning',
            currentOrderId: null,
          });
        }
      }
      this.events.emit('order.completed', { orderId });
    });

    return this.getOrder(orderId);
  }

  releaseTable(tableId: string): void {
    this.db.raw
      .prepare(`UPDATE restaurant_tables SET status='free', current_order_id=NULL, updated_at=? WHERE id=?`)
      .run(new Date().toISOString(), tableId);
    this.events.emit('table.status_changed', {
      tableId,
      oldStatus: 'cleaning',
      newStatus: 'free',
      currentOrderId: null,
    });
  }

  // ─── Queries ──────────────────────────────────────────────────────────────

  getOrder(orderId: string): Order {
    const row = this.db.raw
      .prepare<[string], OrderRow>('SELECT * FROM orders WHERE id=?')
      .get(orderId) as OrderRow | undefined;
    if (!row) throw new NotFoundException(`Order ${orderId} not found`);
    return this.mapOrder(row);
  }

  /** A table that was removed, or that is on hold, takes no new orders. */
  private assertTableTakesOrders(tableId: string): void {
    const t = this.db.raw.prepare('SELECT name, is_active FROM restaurant_tables WHERE id = ?').get(tableId) as { name: string; is_active: number } | undefined;
    if (!t || t.is_active !== 1) throw new ConflictException('That table is not in use any more.');
    const hold = this.holds.active('table', tableId);
    if (hold) throw new ConflictException(`${t.name} is on hold${hold.reason ? `: ${hold.reason}` : ''}. No orders are taken until the hold is lifted.`);
  }

  listOrders(status?: string, waiterUserId?: string): Order[] {
    const where: string[] = [];
    const args: string[] = [];
    if (status) { where.push('status = ?'); args.push(status); }
    // a waiter's own running orders, so they can see what they took and ask for a change
    if (waiterUserId) { where.push('waiter_user_id = ?'); args.push(waiterUserId); }
    const sql = `SELECT * FROM orders${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT 200`;
    const rows = this.db.raw.prepare(sql).all(...args) as OrderRow[];
    return rows.map((r) => this.mapOrder(r));
  }

  listOrdersByTable(tableId: string): Order[] {
    const rows = this.db.raw
      .prepare<[string], OrderRow>('SELECT * FROM orders WHERE table_id=? ORDER BY created_at DESC')
      .all(tableId) as OrderRow[];
    return rows.map((r) => this.mapOrder(r));
  }

  getActiveOrderForTable(tableId: string): Order | null {
    const row = this.db.raw
      .prepare<[string], OrderRow>("SELECT * FROM orders WHERE table_id=? AND status='placed'")
      .get(tableId) as OrderRow | undefined;
    return row ? this.mapOrder(row) : null;
  }

  // ─── Internal helpers ─────────────────────────────────────────────────────

  private insertOrderItems(orderId: string, items: AddItemInput[], now: string): string[] {
    const ids: string[] = [];
    for (const item of items) {
      const itemId = crypto.randomUUID();
      ids.push(itemId);
      this.db.raw
        .prepare(
          `INSERT INTO order_items(id,order_id,menu_item_id,menu_item_name,menu_item_price,
            variant_id,variant_name,variant_price_delta,quantity,instructions,
            cgst_rate,sgst_rate,course,priority,created_at,device_id)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          itemId, orderId, item.menuItemId, item.menuItemName, item.menuItemPrice,
          item.variantId ?? null, item.variantName ?? null, item.variantPriceDelta ?? 0,
          item.quantity, item.instructions ?? null,
          item.cgstRate, item.sgstRate,
          Math.max(0, Math.min(9, Math.round(item.course ?? 0))), item.priority ? 1 : 0,
          now, this.db.deviceId,
        );

      for (const addon of item.addons ?? []) {
        this.db.raw
          .prepare(
            `INSERT INTO order_item_addons(id,order_item_id,addon_id,addon_name,addon_price,quantity,device_id)
             VALUES(?,?,?,?,?,?,?)`,
          )
          .run(
            crypto.randomUUID(), itemId, addon.addonId, addon.addonName,
            addon.addonPrice, addon.quantity, this.db.deviceId,
          );
      }
    }
    return ids;
  }

  private mapOrder(row: OrderRow): Order {
    const items = this.mapOrderItems(row.id);
    const waiterRow = this.db.raw
      .prepare<[string], { name: string }>('SELECT name FROM users WHERE id=?')
      .get(row.waiter_user_id) as { name: string } | undefined;
    const tableRow = row.table_id
      ? (this.db.raw.prepare<[string], { name: string }>('SELECT name FROM restaurant_tables WHERE id=?').get(row.table_id) as { name: string } | undefined)
      : undefined;

    return {
      id: row.id,
      tableId: row.table_id,
      tableName: tableRow?.name ?? null,
      orderType: row.order_type as OrderType,
      status: row.status as Order['status'],
      waiterUserId: row.waiter_user_id,
      waiterName: waiterRow?.name ?? 'Unknown',
      customerName: row.customer_name,
      customerMobile: row.customer_mobile,
      idempotencyKey: row.idempotency_key,
      notes: row.notes,
      covers: row.covers ?? 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deviceId: row.device_id,
      items,
    };
  }

  private mapOrderItems(orderId: string): OrderItem[] {
    const rows = this.db.raw
      .prepare<[string], OrderItemRow>('SELECT * FROM order_items WHERE order_id=? ORDER BY created_at')
      .all(orderId) as OrderItemRow[];

    return rows.map((r): OrderItem => {
      const addons = (
        this.db.raw.prepare<[string], OrderItemAddonRow>('SELECT * FROM order_item_addons WHERE order_item_id=?').all(r.id) as OrderItemAddonRow[]
      ).map((a): OrderItemAddon => ({
        id: a.id, orderItemId: a.order_item_id, addonId: a.addon_id,
        addonName: a.addon_name, addonPrice: a.addon_price, quantity: a.quantity,
      }));

      return {
        id: r.id,
        orderId: r.order_id,
        menuItemId: r.menu_item_id,
        menuItemName: r.menu_item_name,
        menuItemPrice: r.menu_item_price,
        variantId: r.variant_id,
        variantName: r.variant_name,
        variantPriceDelta: r.variant_price_delta,
        unitPrice: r.menu_item_price + r.variant_price_delta,
        quantity: r.quantity,
        instructions: r.instructions,
        course: r.course ?? 0,
        priority: (r.priority ?? 0) === 1,
        cgstRate: r.cgst_rate,
        sgstRate: r.sgst_rate,
        cancelledAt: r.cancelled_at,
        addons,
      };
    });
  }
}
