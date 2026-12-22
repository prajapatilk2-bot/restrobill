import { Perm, PermGuard } from '../access/perm.guard';
import {
  Controller, Get, Post, Patch, Param, Body, Query, UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { OrdersService, AddItemInput } from './orders.service';
import { MenuService } from '../menu/menu.service';
import { JwtAuthGuard, CurrentUser } from '../auth/guards';
import type { JwtPayload } from '../auth/auth.service';
import type { OrderType } from '@restrobill/shared';

/** Simplified item from web client: only id, qty, optional variant/addon/notes */
interface WebOrderItem {
  menuItemId: string;
  qty: number;
  variantId?: string;
  addonIds?: string[];
  notes?: string;
}

@Controller('api/orders')
@UseGuards(JwtAuthGuard)
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly menu: MenuService,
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
        cgstRate: menuItem.cgstRate,
        sgstRate: menuItem.sgstRate,
        addons,
      };
    });
  }

  @Get()
  list(@Query('status') status?: string, @Query('tableId') tableId?: string) {
    if (tableId) return this.orders.listOrdersByTable(tableId);
    return this.orders.listOrders(status);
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

  @Patch(':id/items/cancel')
  @UseGuards(PermGuard) @Perm('order.cancelItem')
  cancelItems(
    @Param('id') id: string,
    @Body() body: { itemIds: string[] },
  ) {
    return this.orders.cancelItems(id, body.itemIds);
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
