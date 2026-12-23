import { Perm, PermGuard } from '../access/perm.guard';
import {
  Controller, Get, Post, Patch, Param, Body, Query, UseGuards, Req, HttpCode,
  BadRequestException,
} from '@nestjs/common';
import { OrdersService, AddItemInput } from './orders.service';
import { MenuService } from '../menu/menu.service';
import { JwtAuthGuard, CurrentUser } from '../auth/guards';
import type { JwtPayload } from '../auth/auth.service';
import type { OrderType } from '@restrobill/shared';
import type { AuthorizedRequest } from '../access/permissions.service';
import { AuditService } from '../access/audit.service';
import { KotChangesService, type KotChangeRequest } from '../kot/kot-changes.service';

/** Simplified item from web client: only id, qty, optional variant/addon/notes */
interface WebOrderItem {
  menuItemId: string;
  qty: number;
  variantId?: string;
  addonIds?: string[];
  notes?: string;
  /** which course it belongs to: 1 starters, 2 main, 3 sweet (0 = not set) */
  course?: number;
  /** cook this one first */
  priority?: boolean;
}

@Controller('api/orders')
@UseGuards(JwtAuthGuard)
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly menu: MenuService,
    private readonly changes: KotChangesService,
    private readonly audit: AuditService,
  ) {}

  /** Resolve WebOrderItem[] → AddItemInput[] by looking up menu data */
  private resolveItems(items: WebOrderItem[]): AddItemInput[] {
    return items.map((wi) => {
      const menuItem = this.menu.getItem(wi.menuItemId);

      let unitPrice = menuItem.basePrice;
      let variantId: string | undefined;
      let variantName: string | undefined;
      let variantPriceDelta = 0;

      if (wi.variantId) {
        const variant = menuItem.variants.find((v) => v.id === wi.variantId);
        if (!variant) throw new BadRequestException(`Variant ${wi.variantId} not found`);
        variantId = variant.id;
        variantName = variant.name;
        variantPriceDelta = variant.priceDelta;
        unitPrice = menuItem.basePrice + variant.priceDelta;
      }

      const addons: AddItemInput['addons'] = [];
      for (const addonId of wi.addonIds ?? []) {
        const addon = menuItem.addons.find((a) => a.id === addonId);
        if (!addon) throw new BadRequestException(`Addon ${addonId} not found`);
        addons.push({ addonId: addon.id, addonName: addon.name, addonPrice: addon.price, quantity: 1 });
        unitPrice += addon.price;
      }

      return {
        menuItemId: menuItem.id,
        menuItemName: menuItem.name,
        menuItemPrice: menuItem.basePrice,
        variantId,
        variantName,
        variantPriceDelta,
        quantity: wi.qty,
        instructions: wi.notes,
        course: wi.course,
        priority: wi.priority,
        cgstRate: menuItem.cgstRate,
        sgstRate: menuItem.sgstRate,
        addons,
      };
    });
  }

  @Get()
  list(
    @CurrentUser() user: JwtPayload,
    @Query('status') status?: string,
    @Query('tableId') tableId?: string,
    @Query('mine') mine?: string,
  ) {
    if (tableId) return this.orders.listOrdersByTable(tableId);
    // "mine" is how a waiter sees their own running orders on their phone
    return this.orders.listOrders(status, mine === 'true' ? user.sub : undefined);
  }

  @Get('table/:tableId/active')
  getActiveForTable(@Param('tableId') tableId: string) {
    return this.orders.getActiveOrderForTable(tableId);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.orders.getOrder(id);
  }

  @Post()
  @UseGuards(PermGuard) @Perm('order.take')
  placeOrder(
    @Body() body: {
      idempotencyKey: string;
      tableId?: string;
      orderType: OrderType;
      customerName?: string;
      customerMobile?: string;
      notes?: string;
      /** how many people are eating (printed on the kitchen ticket) */
      covers?: number;
      items: WebOrderItem[];
    },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.orders.placeOrder({
      ...body,
      waiterUserId: user.sub,
      items: this.resolveItems(body.items),
    });
  }

  @Post(':id/items')
  @UseGuards(PermGuard) @Perm('order.modifyItem')
  addItems(
    @Param('id') id: string,
    @Body() body: { items: WebOrderItem[] },
  ) {
    return this.orders.addItems(id, this.resolveItems(body.items));
  }

  /**
   * Take items off an order. If the kitchen already has the order, the owner's rule decides who may do it (the waiter,
   * somebody at the POS, or only with a manager's PIN), a reason is always needed, and a CANCEL KOT is printed.
   */
  @Patch(':id/items/cancel')
  @UseGuards(PermGuard) @Perm('order.cancelItem')
  async cancelItems(
    @Param('id') id: string,
    @Body() body: { itemIds: string[]; reason?: string },
    @CurrentUser() user: JwtPayload,
    @Req() req: AuthorizedRequest,
  ) {
    const reason = await this.changes.checkCancel(req, id, body.reason ?? '');
    const names = this.orders.getOrder(id).items.filter((i) => body.itemIds?.includes(i.id)).map((i) => `${i.quantity}x ${i.menuItemName}`);
    return this.audit.with(
      () => this.orders.cancelItems(id, body.itemIds, reason),
      () => ({
        user, action: 'order.cancelItem', entity: 'order', entityId: id,
        summary: `Took ${names.join(', ') || 'items'} off the order`,
        before: { items: names }, after: { items: [] },
        reason: reason || null,
      }),
    );
  }

  // ─── a waiter asks for a change to an order the kitchen already has ───────

  /**
   * What has been asked. Anybody logged in may look, but a waiter sees only their own requests: the counter and the
   * managers see them all.
   */
  @Get('changes/list')
  @UseGuards(PermGuard) @Perm()
  listChanges(
    @CurrentUser() user: JwtPayload,
    @Query('status') status?: 'pending' | 'done' | 'refused',
    @Query('orderId') orderId?: string,
  ): KotChangeRequest[] {
    return this.changes.list(status, orderId, this.changes.onlyOwn(user.sub) ? user.sub : undefined);
  }

  @Post(':id/change-request')
  @UseGuards(PermGuard) @Perm('order.take')
  requestChange(
    @Param('id') id: string,
    @Body() body: { orderItemId?: string; kind?: 'cancel' | 'note'; reason: string; note?: string },
    @CurrentUser() user: JwtPayload,
  ): KotChangeRequest {
    return this.changes.create(user, { ...body, orderId: id });
  }

  @Patch('changes/:requestId/:decision') @HttpCode(200)
  @UseGuards(PermGuard) @Perm('order.cancelItem')
  decideChange(
    @Param('requestId') requestId: string,
    @Param('decision') decision: string,
    @Body() body: { note?: string },
    @CurrentUser() user: JwtPayload,
  ): KotChangeRequest {
    if (decision !== 'done' && decision !== 'refused') throw new BadRequestException('Say whether the request was carried out or refused.');
    return this.changes.decide(user, requestId, decision, body?.note);
  }

  @Patch(':id/complete')
  @UseGuards(PermGuard) @Perm('order.complete')
  complete(@Param('id') id: string) {
    return this.orders.completeOrder(id);
  }

  @Patch('table/:tableId/release')
  @UseGuards(PermGuard) @Perm('table.free')
  releaseTable(@Param('tableId') tableId: string) {
    this.orders.releaseTable(tableId);
    return { ok: true };
  }
}
