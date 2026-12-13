import {
  Controller, Get, Post, Patch, Param, Body, Query, UseGuards,
} from '@nestjs/common';
import { OrdersService, PlaceOrderInput, AddItemInput } from './orders.service';
import { JwtAuthGuard, CurrentUser } from '../auth/guards';
import type { JwtPayload } from '../auth/auth.service';

@Controller('api/orders')
@UseGuards(JwtAuthGuard)
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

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
  placeOrder(
    @Body() body: Omit<PlaceOrderInput, 'waiterUserId'>,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.orders.placeOrder({ ...body, waiterUserId: user.sub });
  }

  @Post(':id/items')
  addItems(
    @Param('id') id: string,
    @Body() body: { items: AddItemInput[] },
  ) {
    return this.orders.addItems(id, body.items);
  }

  @Patch(':id/items/cancel')
  cancelItems(
    @Param('id') id: string,
    @Body() body: { itemIds: string[] },
  ) {
    return this.orders.cancelItems(id, body.itemIds);
  }

  @Patch(':id/complete')
  complete(@Param('id') id: string) {
    return this.orders.completeOrder(id);
  }

  @Patch('table/:tableId/release')
  releaseTable(@Param('tableId') tableId: string) {
    this.orders.releaseTable(tableId);
    return { ok: true };
  }
}
