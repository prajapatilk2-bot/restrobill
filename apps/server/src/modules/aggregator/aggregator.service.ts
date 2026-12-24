import {
  Injectable, Logger, NotFoundException, BadRequestException, ConflictException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import { OrdersService, PlaceOrderInput } from '../orders/orders.service';
import { MenuService } from '../menu/menu.service';
import type {
  AggregatorChannel, AggregatorOrder, AggregatorOrderItem,
  AggregatorChannelType, AggregatorOrderStatus, AggregatorEventType,
  IntegrationEvent, MenuChannelAvailability,
} from '@restrobill/shared';

const UUID_RE = /^[0-9a-f-]{36}$/;
function requireUuid(id: unknown, field = 'id'): string {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new BadRequestException(`${field} must be a valid UUID`);
  return id;
}
function requireString(v: unknown, field = 'value'): string {
  if (typeof v !== 'string' || v.trim().length === 0) throw new BadRequestException(`${field} is required`);
  return v.trim();
}
function requireNumber(v: unknown, field = 'value'): number {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new BadRequestException(`${field} must be a number`);
  return n;
}
function nowIso(): string { return new Date().toISOString(); }
function uid(): string { return requireUuid(crypto.randomUUID(), 'uuid'); }

interface ChannelRow {
  id: string; channel: string; name: string;
  api_key: string; api_secret: string; webhook_url: string;
  is_active: number; direct_to_kitchen: number;
  created_at: string; updated_at: string; device_id: string;
}

interface AggregatorOrderRow {
  id: string; channel_order_id: string; channel: string;
  customer_name: string; customer_mobile: string;
  delivery_address: string; delivery_person: string | null;
  pickup_destination: string | null; source: string;
  status: string; assigned_kitchen_section: string | null;
  total_amount: number; channel_order_data: string;
  created_at: string; updated_at: string; device_id: string;
}

interface IntegrationEventRow {
  id: string; channel: string; event_type: string;
  channel_order_id: string; payload: string;
  processed: number; created_at: string; device_id: string;
}

interface MenuChannelAvailabilityRow {
  menu_item_id: string; channel: string;
  is_available: number; updated_at: string; device_id: string;
}

/** How long (ms) an aggregator order waits before being considered stale for auto-cancellation. */
const STALE_ORDER_MS = 30 * 60 * 1000; // 30 minutes

@Injectable()
export class AggregatorService {
  private readonly logger = new Logger(AggregatorService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly orders: OrdersService,
    private readonly menu: MenuService,
  ) {}

  // ─── Channels ──────────────────────────────────────────────────────────────

  listChannels(channel?: AggregatorChannelType): AggregatorChannel[] {
    let sql = 'SELECT * FROM aggregator_channels WHERE 1=1'; const params: unknown[] = [];
    if (channel) { sql += ' AND channel=?'; params.push(channel); }
    sql += ' ORDER BY channel, name';
    const rows = this.db.raw.prepare(sql) as any;
    return (rows.all(...params) as ChannelRow[]).map(r => this.mapChannel(r));
  }

  getChannel(id: string): AggregatorChannel {
    const r = this.db.raw.prepare<[string], ChannelRow>(
      'SELECT * FROM aggregator_channels WHERE id=?'
    ).get(id) as ChannelRow | undefined;
    if (!r) throw new NotFoundException(`Aggregator channel ${id} not found`);
    return this.mapChannel(r);
  }

  getChannelByChannel(channel: AggregatorChannelType): AggregatorChannel | undefined {
    const r = this.db.raw.prepare<[string], ChannelRow>(
      'SELECT * FROM aggregator_channels WHERE channel=? AND is_active=1'
    ).get(channel) as ChannelRow | undefined;
    return r ? this.mapChannel(r) : undefined;
  }

  createChannel(input: {
    channel: AggregatorChannelType; name: string;
    api_key: string; api_secret: string; webhook_url: string;
    direct_to_kitchen?: boolean;
  }, actorId: string): AggregatorChannel {
    requireString(input.channel, 'channel');
    requireString(input.name, 'name');
    requireString(input.api_key, 'api_key');
    requireString(input.api_secret, 'api_secret');
    requireString(input.webhook_url, 'webhook_url');

    // prevent duplicate channel
    const existing = this.getChannelByChannel(input.channel);
    if (existing) throw new ConflictException(`Aggregator channel ${input.channel} already exists`);

    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`
      INSERT INTO aggregator_channels(id,channel,name,api_key,api_secret,webhook_url,is_active,direct_to_kitchen,created_at,updated_at,device_id)
      VALUES(?,?,?,?,?,?,1,?,?,?,?)`).run(
      id, input.channel, input.name, input.api_key, input.api_secret,
      input.webhook_url, input.direct_to_kitchen ? 1 : 0,
      ts, ts, this.db.deviceId,
    );
    return this.getChannel(id);
  }

  updateChannel(id: string, input: {
    name?: string; api_key?: string; api_secret?: string;
    webhook_url?: string; is_active?: boolean; direct_to_kitchen?: boolean;
  }, actorId: string): AggregatorChannel {
    const existing = this.getChannel(id);
    const ts = nowIso();

    const sets: string[] = [];
    const params: unknown[] = [];
    if (input.name !== undefined) { sets.push('name=?'); params.push(input.name); }
    if (input.api_key !== undefined) { sets.push('api_key=?'); params.push(input.api_key); }
    if (input.api_secret !== undefined) { sets.push('api_secret=?'); params.push(input.api_secret); }
    if (input.webhook_url !== undefined) { sets.push('webhook_url=?'); params.push(input.webhook_url); }
    if (input.is_active !== undefined) { sets.push('is_active=?'); params.push(input.is_active ? 1 : 0); }
    if (input.direct_to_kitchen !== undefined) { sets.push('direct_to_kitchen=?'); params.push(input.direct_to_kitchen ? 1 : 0); }
    if (sets.length === 0) return existing;

    sets.push('updated_at=?'); params.push(ts);
    params.push(id);

    this.db.raw.prepare(
      `UPDATE aggregator_channels SET ${sets.join(', ')} WHERE id=?`
    ).run(...params);

    // audit line
    this.writeAudit('aggregator_channel.update', id, actorId,
      `Aggregator channel ${existing.name} updated`,
      JSON.stringify({ name: existing.name, is_active: existing.is_active, direct_to_kitchen: existing.direct_to_kitchen }),
      JSON.stringify({ name: input.name, is_active: input.is_active, direct_to_kitchen: input.direct_to_kitchen }),
    );

    return this.getChannel(id);
  }

  deleteChannel(id: string, actorId: string): void {
    const existing = this.getChannel(id);
    this.db.raw.prepare('DELETE FROM aggregator_channels WHERE id=?').run(id);
    this.writeAudit('aggregator_channel.delete', id, actorId,
      `Aggregator channel ${existing.name} deleted`,
      JSON.stringify({ name: existing.name, channel: existing.channel }),
      null,
    );
  }

  private mapChannel(r: ChannelRow): AggregatorChannel {
    return {
      id: r.id, channel: r.channel as AggregatorChannelType, name: r.name,
      api_key: r.api_key, api_secret: r.api_secret, webhook_url: r.webhook_url,
      is_active: Boolean(r.is_active),
      direct_to_kitchen: Boolean(r.direct_to_kitchen),
      created_at: r.created_at, updated_at: r.updated_at, deviceId: r.device_id,
    };
  }

  // ─── Aggregator Orders ────────────────────────────────────────────────────

  listAggregatorOrders(channel?: AggregatorChannelType): AggregatorOrder[] {
    let sql = 'SELECT * FROM aggregator_orders WHERE 1=1'; const params: unknown[] = [];
    if (channel) { sql += ' AND channel=?'; params.push(channel); }
    sql += ' ORDER BY created_at DESC';
    const rows = this.db.raw.prepare(sql) as any;
    return (rows.all(...params) as AggregatorOrderRow[]).map(r => this.mapAggregatorOrder(r));
  }

  getAggregatorOrder(id: string): AggregatorOrder {
    const r = this.db.raw.prepare<[string], AggregatorOrderRow>(
      'SELECT * FROM aggregator_orders WHERE id=?'
    ).get(id) as AggregatorOrderRow | undefined;
    if (!r) throw new NotFoundException(`Aggregator order ${id} not found`);
    return this.mapAggregatorOrder(r);
  }

  private mapAggregatorOrder(r: AggregatorOrderRow): AggregatorOrder {
    return {
      id: r.id, channel_order_id: r.channel_order_id, channel: r.channel as AggregatorChannelType,
      customer_name: r.customer_name, customer_mobile: r.customer_mobile,
      delivery_address: r.delivery_address, delivery_person: r.delivery_person,
      pickup_destination: r.pickup_destination, source: r.source,
      status: r.status as AggregatorOrderStatus,
      assigned_kitchen_section: r.assigned_kitchen_section,
      total_amount: r.total_amount,
      channel_order_data: JSON.parse(r.channel_order_data ?? '{}'),
      created_at: r.created_at, updated_at: r.updated_at, deviceId: r.device_id,
    };
  }

  // ─── Webhook ingestion ────────────────────────────────────────────────────

  /**
   * Process an incoming aggregator webhook order.
   * Idempotent: same channel_order_id is processed only once.
   * Converts the aggregator order into an internal order via the Common Order Engine.
   */
  ingestOrder(channel: AggregatorChannelType, payload: any): AggregatorOrder {
    try {
      return this.ingestOrderImpl(channel, payload);
    } catch (e: any) {
      throw new BadRequestException(e.message || 'Unknown error in ingestOrder');
    }
  }

  private ingestOrderImpl(channel: AggregatorChannelType, payload: any): AggregatorOrder {
    const ch = this.getChannelByChannel(channel);
    if (!ch) throw new BadRequestException(`Aggregator channel ${channel} is not configured or inactive`);

    const channelOrderId = requireString(payload?.channel_order_id ?? payload?.order_id, 'channel_order_id');

    // idempotency: same channel order id processed only once
    const existing = this.db.raw.prepare<[string, string], { id: string }>(
      'SELECT id FROM aggregator_orders WHERE channel=? AND channel_order_id=?'
    ).get(channel, channelOrderId) as { id: string } | undefined;
    if (existing) {
      this.logger.debug(`Idempotent aggregator order: ${channelOrderId}`);
      return this.getAggregatorOrder(existing.id);
    }

    // record the integration event first
    const eventId = uid(); const ts = nowIso();
    this.db.raw.prepare(`
      INSERT INTO integration_events(id,channel,event_type,channel_order_id,payload,processed,created_at,device_id)
      VALUES(?,?,?,'order_received',?,0,?,?)`).run(
      eventId, channel, channelOrderId, JSON.stringify(payload ?? {}), ts, this.db.deviceId,
    );

    const customerName = requireString(payload?.customer_name ?? payload?.customer?.name, 'customer_name');
    const customerMobile = requireString(payload?.customer_mobile ?? payload?.customer?.mobile ?? payload?.customer?.phone, 'customer_mobile');
    const deliveryAddress = requireString(payload?.delivery_address ?? payload?.address, 'delivery_address');
    const deliveryPerson = payload?.delivery_person ?? payload?.delivery_agent?.name ?? '';
    const pickupDestination = payload?.pickup_destination ?? payload?.pickup_location ?? '';
    const items: any[] = Array.isArray(payload?.items) ? payload.items : [];
    if (items.length === 0) throw new BadRequestException('Aggregator order must have at least one item');

    // resolve items against menu to get prices and tax rates
    const resolvedItems: { menuItemId: string; menuItemName: string; menuItemPrice: number;
      variantId?: string; variantName?: string; variantPriceDelta?: number;
      quantity: number; instructions: string | null; cgstRate: number; sgstRate: number; course?: number;
      addons?: { addonId: string; addonName: string; addonPrice: number; quantity: number }[]; }[] = [];

    let totalAmount = 0;
    for (const it of items) {
      const menuItem = this.menu.getItem(it.channel_item_id ?? it.item_id ?? it.id);
      if (!menuItem) throw new BadRequestException(`Menu item ${it.channel_item_id ?? it.item_id ?? it.id} not found`);

      let unitPrice = menuItem.basePrice;
      let variantId: string | undefined;
      let variantName: string | undefined;
      let variantPriceDelta = 0;

      if (it.variant_id) {
        const variant = menuItem.variants.find((v) => v.id === it.variant_id);
        if (!variant) throw new BadRequestException(`Variant ${it.variant_id} not found`);
        variantId = variant.id;
        variantName = variant.name;
        variantPriceDelta = variant.priceDelta;
        unitPrice = menuItem.basePrice + variant.priceDelta;
      }

      const qty = requireNumber(it.quantity, 'quantity');
      const addons: { addonId: string; addonName: string; addonPrice: number; quantity: number }[] = [];
      for (const ad of it.addons ?? []) {
        const addon = menuItem.addons.find((a) => a.id === ad.addon_id);
        if (!addon) throw new BadRequestException(`Addon ${ad.addon_id} not found`);
        addons.push({ addonId: addon.id, addonName: addon.name, addonPrice: addon.price, quantity: requireNumber(ad.quantity, 'addon quantity') });
      }

      const lineTotal = qty * (unitPrice + variantPriceDelta) + addons.reduce((s, a) => s + a.addonPrice * a.quantity, 0);
      totalAmount += lineTotal;

      resolvedItems.push({
        menuItemId: menuItem.id,
        menuItemName: menuItem.name,
        menuItemPrice: menuItem.basePrice,
        variantId, variantName, variantPriceDelta,
        quantity: qty,
        instructions: it.instructions ?? null,
        cgstRate: menuItem.cgstRate,
        sgstRate: menuItem.sgstRate,
        course: it.course ?? 0,
        addons,
      });
    }

    const idempotencyKey = `agg_${channel}_${channelOrderId}`;

    // Determine if this channel routes directly to kitchen (bypass POS)
    const directToKitchen = ch?.direct_to_kitchen ?? false;
    const initialStatus = directToKitchen ? 'accepted' : 'received';

    let aggId = '';
    let internalOrderId: string | undefined;
    this.db.transaction(() => {
      // create the aggregator order record first
      aggId = uid();
      this.db.raw.prepare(`
        INSERT INTO aggregator_orders(id,channel_order_id,channel,customer_name,customer_mobile,
          delivery_address,delivery_person,pickup_destination,source,status,assigned_kitchen_section,
          total_amount,channel_order_data,created_at,updated_at,device_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        aggId, channelOrderId, channel, customerName, customerMobile,
        deliveryAddress, deliveryPerson, pickupDestination, 'aggregator', initialStatus,
        '', totalAmount, JSON.stringify(payload ?? {}),
        ts, ts, this.db.deviceId,
      );

      // mark event as processed
      this.db.raw.prepare('UPDATE integration_events SET processed=1 WHERE id=?').run(eventId);

      // place internal order via Common Order Engine
      internalOrderId = this.placeInternalOrder({
        channelOrderId, channel, customerName, customerMobile,
        deliveryAddress, deliveryPerson, pickupDestination,
        items: resolvedItems, totalAmount, idempotencyKey, ts,
        direct_to_kitchen: directToKitchen,
      });
    });

    // emit events outside transaction
    this.events.emit('aggregator.order_received', {
      aggregatorOrderId: internalOrderId!, channelOrderId, channel,
      customerName, customerMobile, totalAmount,
    });

    return this.getAggregatorOrder(aggId);
  }

  private placeInternalOrder(input: {
    channelOrderId: string; channel: AggregatorChannelType;
    customerName: string; customerMobile: string;
    deliveryAddress: string; deliveryPerson: string | null;
    pickupDestination: string | null;
    items: { menuItemId: string; menuItemName: string; menuItemPrice: number;
      variantId?: string; variantName?: string; variantPriceDelta?: number;
      quantity: number; instructions: string | null;
      cgstRate: number; sgstRate: number; course?: number;
      addons?: { addonId: string; addonName: string; addonPrice: number; quantity: number }[]; }[];
    totalAmount: number; idempotencyKey: string; ts: string;
    direct_to_kitchen?: boolean;
  }): string {
    const orderId = uid();

    // aggregator orders have no waiter; use first active admin as the responsible user
    const responsibleUser = this.db.raw.prepare<[], { id: string } | undefined>(
      `SELECT id FROM users WHERE role='admin' AND is_active=1 ORDER BY created_at LIMIT 1`
    ).get() as { id: string } | undefined;
    if (!responsibleUser) throw new BadRequestException('No admin user found for aggregator order');

    // Internal orders always start as 'placed'; aggregator order status is tracked separately
    const orderStatus = 'placed';

    this.db.raw.prepare(`
      INSERT INTO orders(id,table_id,order_type,status,waiter_user_id,
        customer_name,customer_mobile,idempotency_key,notes,covers,created_at,updated_at,device_id)
       VALUES(?,NULL,'takeaway',?,?,?,?,?,?,?,?,?,?)`).run(
      orderId, orderStatus, responsibleUser.id, input.customerName, input.customerMobile, input.idempotencyKey,
      `Aggregator order (${input.channel}: ${input.channelOrderId})\nDelivery: ${input.deliveryAddress}`,
      1, input.ts, input.ts, this.db.deviceId,
    );

    // insert order items (menu items resolved against menu)
    for (const it of input.items) {
      const itemId = uid();
      this.db.raw.prepare(`
        INSERT INTO order_items(id,order_id,menu_item_id,menu_item_name,menu_item_price,
          variant_id,variant_name,variant_price_delta,quantity,instructions,
          cgst_rate,sgst_rate,course,priority,created_at,device_id)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        itemId, orderId, it.menuItemId, it.menuItemName, it.menuItemPrice,
        it.variantId ?? null, it.variantName ?? null, it.variantPriceDelta ?? 0,
        it.quantity, it.instructions, it.cgstRate, it.sgstRate, it.course ?? 0,
        0, input.ts, this.db.deviceId,
      );

      // insert item addons
      for (const ad of it.addons ?? []) {
        this.db.raw.prepare(`
          INSERT INTO order_item_addons(id,order_item_id,addon_id,addon_name,addon_price,quantity,device_id)
           VALUES(?,?,?,?,?,?,?)`).run(
          uid(), itemId, ad.addonId, ad.addonName, ad.addonPrice, ad.quantity, this.db.deviceId,
        );
      }
    }

    // emit order.placed event so kitchen screens pick it up
    this.events.emit('order.placed', {
      orderId, tableId: null, orderType: 'delivery',
      waiterUserId: null, customerName: input.customerName,
    });

    return orderId;
  }

  // ─── Order Management ─────────────────────────────────────────────────────

  acceptOrder(id: string, actorId: string): AggregatorOrder {
    const order = this.getAggregatorOrder(id);
    if (order.status !== 'received') throw new BadRequestException(`Cannot accept order in status '${order.status}'`);

    this.db.raw.prepare(`UPDATE aggregator_orders SET status='accepted', updated_at=? WHERE id=?`).run(nowIso(), id);
    this.writeAudit('aggregator_order.accept', id, actorId,
      `Aggregator order ${order.channel_order_id} accepted`,
      JSON.stringify({ status: order.status }),
      JSON.stringify({ status: 'accepted' }),
    );

    // emit event so kitchen can pick it up
    const internalOrder = this.findInternalOrder(order.channel_order_id, order.channel);
    if (internalOrder) {
      this.events.emit('aggregator.order_accepted', {
        orderId: internalOrder.id, channelOrderId: order.channel_order_id, channel: order.channel,
      });
    }

    return this.getAggregatorOrder(id);
  }

  rejectOrder(id: string, reason: string | null, actorId: string): AggregatorOrder {
    const order = this.getAggregatorOrder(id);
    if (order.status !== 'received') throw new BadRequestException(`Cannot reject order in status '${order.status}'`);

    this.db.raw.prepare(`UPDATE aggregator_orders SET status='cancelled', updated_at=? WHERE id=?`).run(nowIso(), id);
    this.writeAudit('aggregator_order.reject', id, actorId,
      `Aggregator order ${order.channel_order_id} rejected${reason ? ': ' + reason : ''}`,
      JSON.stringify({ status: order.status }),
      JSON.stringify({ status: 'cancelled', reason }),
    );

    return this.getAggregatorOrder(id);
  }

  cancelOrder(id: string, reason: string | null, actorId: string): AggregatorOrder {
    const order = this.getAggregatorOrder(id);
    if (order.status === 'cancelled') throw new BadRequestException('Order is already cancelled');
    if (order.status === 'delivered') throw new BadRequestException('Cannot cancel a delivered order');

    this.db.raw.prepare(`UPDATE aggregator_orders SET status='cancelled', updated_at=? WHERE id=?`).run(nowIso(), id);
    this.writeAudit('aggregator_order.cancel', id, actorId,
      `Aggregator order ${order.channel_order_id} cancelled${reason ? ': ' + reason : ''}`,
      JSON.stringify({ status: order.status }),
      JSON.stringify({ status: 'cancelled', reason }),
    );

    return this.getAggregatorOrder(id);
  }

  private findInternalOrder(channelOrderId: string, channel: AggregatorChannelType): { id: string } | undefined {
    const r = this.db.raw.prepare<[string], { id: string } | undefined>(
      `SELECT id FROM orders WHERE idempotency_key=? LIMIT 1`
    ).get(`agg_${channel}_${channelOrderId}`) as { id: string } | undefined;
    return r;
  }

  // ─── Integration Events ───────────────────────────────────────────────────

  listIntegrationEvents(channel?: AggregatorChannelType, processed?: boolean): IntegrationEvent[] {
    let sql = 'SELECT * FROM integration_events WHERE 1=1'; const params: unknown[] = [];
    if (channel) { sql += ' AND channel=?'; params.push(channel); }
    if (processed !== undefined) { sql += ' AND processed=?'; params.push(processed ? 1 : 0); }
    sql += ' ORDER BY created_at DESC';
    const rows = this.db.raw.prepare(sql) as any;
    return (rows.all(...params) as IntegrationEventRow[]).map(r => this.mapIntegrationEvent(r));
  }

  private mapIntegrationEvent(r: IntegrationEventRow): IntegrationEvent {
    return {
      id: r.id, channel: r.channel as AggregatorChannelType,
      event_type: r.event_type as AggregatorEventType,
      channel_order_id: r.channel_order_id,
      payload: JSON.parse(r.payload ?? '{}'),
      processed: Boolean(r.processed),
      created_at: r.created_at, deviceId: r.device_id,
    };
  }

  // ─── Menu channel availability ────────────────────────────────────────────

  listMenuChannelAvailability(menuItemId?: string): MenuChannelAvailability[] {
    let sql = 'SELECT * FROM menu_channel_availability WHERE 1=1'; const params: unknown[] = [];
    if (menuItemId) { sql += ' AND menu_item_id=?'; params.push(menuItemId); }
    sql += ' ORDER BY menu_item_id, channel';
    const rows = this.db.raw.prepare(sql) as any;
    return (rows.all(...params) as MenuChannelAvailabilityRow[]).map(r => this.mapMenuChannelAvailability(r));
  }

  setMenuChannelAvailability(menuItemId: string, channel: AggregatorChannelType, isAvailable: boolean, actorId: string): MenuChannelAvailability {
    const existing = this.db.raw.prepare<[string, string], { menu_item_id: string }>(
      'SELECT menu_item_id FROM menu_channel_availability WHERE menu_item_id=? AND channel=?'
    ).get(menuItemId, channel) as { menu_item_id: string } | undefined;
    const ts = nowIso();

    if (existing) {
      this.db.raw.prepare(`
        UPDATE menu_channel_availability SET is_available=?, updated_at=?, device_id=? WHERE menu_item_id=? AND channel=?`
      ).run(isAvailable ? 1 : 0, ts, this.db.deviceId, menuItemId, channel);
    } else {
      this.db.raw.prepare(`
        INSERT INTO menu_channel_availability(menu_item_id, channel, is_available, updated_at, device_id)
        VALUES(?,?,?,?,?)`).run(
        menuItemId, channel, isAvailable ? 1 : 0, ts, this.db.deviceId,
      );
    }

    this.writeAudit('menu_channel_availability.update', menuItemId, actorId,
      `Menu item availability for ${channel} set to ${isAvailable ? 'available' : 'unavailable'}`,
      null,
      JSON.stringify({ channel, is_available: isAvailable }),
    );

    return this.getMenuChannelAvailability(menuItemId, channel);
  }

  getMenuChannelAvailability(menuItemId: string, channel: AggregatorChannelType): MenuChannelAvailability {
    const r = this.db.raw.prepare<[string, string], MenuChannelAvailabilityRow>(
      'SELECT * FROM menu_channel_availability WHERE menu_item_id=? AND channel=?'
    ).get(menuItemId, channel) as MenuChannelAvailabilityRow | undefined;
    if (!r) {
      return { menu_item_id: menuItemId, channel, is_available: true, updated_at: '', deviceId: '' };
    }
    return this.mapMenuChannelAvailability(r);
  }

  private mapMenuChannelAvailability(r: MenuChannelAvailabilityRow): MenuChannelAvailability {
    return {
      menu_item_id: r.menu_item_id, channel: r.channel as AggregatorChannelType,
      is_available: Boolean(r.is_available),
      updated_at: r.updated_at, deviceId: r.device_id,
    };
  }

  // ─── Kitchen section assignment ───────────────────────────────────────────

  assignKitchenSection(aggregatorOrderId: string, section: string | null, actorId: string): AggregatorOrder {
    const order = this.getAggregatorOrder(aggregatorOrderId);
    this.db.raw.prepare(`UPDATE aggregator_orders SET assigned_kitchen_section=?, updated_at=? WHERE id=?`).run(section ?? '', nowIso(), aggregatorOrderId);
    this.writeAudit('aggregator_order.assign_section', aggregatorOrderId, actorId,
      `Kitchen section for order ${order.channel_order_id} set to ${section ?? 'none'}`,
      JSON.stringify({ assigned_kitchen_section: order.assigned_kitchen_section }),
      JSON.stringify({ assigned_kitchen_section: section }),
    );
    return this.getAggregatorOrder(aggregatorOrderId);
  }

  // ─── Order status sync ────────────────────────────────────────────────────

  updateOrderStatus(id: string, status: AggregatorOrderStatus, actorId: string): AggregatorOrder {
    const order = this.getAggregatorOrder(id);
    if (order.status === status) throw new BadRequestException(`Order is already ${status}`);
    if (order.status === 'cancelled' || order.status === 'delivered') throw new BadRequestException(`Cannot change status of ${order.status} order`);

    this.db.raw.prepare(`UPDATE aggregator_orders SET status=?, updated_at=? WHERE id=?`).run(status, nowIso(), id);
    this.writeAudit('aggregator_order.status_update', id, actorId,
      `Order ${order.channel_order_id} status changed to ${status}`,
      JSON.stringify({ status: order.status }),
      JSON.stringify({ status }),
    );

    // sync back to channel via webhook
    this.syncStatusToChannel(order.channel, order.channel_order_id, status);

    return this.getAggregatorOrder(id);
  }

  private syncStatusToChannel(channel: AggregatorChannelType, channelOrderId: string, status: AggregatorOrderStatus): void {
    const ch = this.getChannelByChannel(channel);
    if (!ch || !ch.webhook_url) return; // no webhook configured, mark as manual update

    // In a real implementation, this would POST to the channel's webhook URL
    // with the updated status. For now, we record the sync intent as an event.
    const eventId = uid(); const ts = nowIso();
    this.db.raw.prepare(`
      INSERT INTO integration_events(id,channel,event_type,channel_order_id,payload,processed,created_at,device_id)
      VALUES(?,?,?,'order_status_updated',?,0,?,?)`).run(
      eventId, channel, channelOrderId, JSON.stringify({ status }), ts, this.db.deviceId,
    );

    this.logger.log(`Sync status to ${channel}: ${channelOrderId} -> ${status} (webhook: ${ch.webhook_url})`);
  }

  // ─── helpers ──────────────────────────────────────────────────────────────

  private writeAudit(action: string, entityId: string, actorId: string,
    summary: string, beforeJson: string | null, afterJson: string | null): void {
    try {
      this.db.raw.prepare(`
        INSERT INTO audit_log(id,at,user_id,action,entity,entity_id,summary,before_json,after_json,reason,device_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
        uid(), nowIso(), actorId, action, 'aggregator_channel', entityId,
        summary, beforeJson, afterJson, null, this.db.deviceId,
      );
    } catch { /* audit table may not exist in older schemas */ }
  }
}
