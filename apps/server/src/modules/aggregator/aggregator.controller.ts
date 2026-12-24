import {
  Controller, Get, Post, Param, Body, Patch, Delete, UseGuards, Query, BadRequestException,
} from '@nestjs/common';
import { JwtAuthGuard, CurrentUser } from '../auth/guards';
import { Perm, PermGuard } from '../access/perm.guard';
import { AggregatorService } from './aggregator.service';
import type { AggregatorChannelType, AggregatorOrderStatus } from '@restrobill/shared';
import type { JwtPayload } from '../auth/auth.service';

function requireBodyString(v: unknown, def: string): string {
  if (v === undefined) return def;
  if (typeof v !== 'string') throw new BadRequestException('expected string');
  return v.trim();
}
function requireBodyBoolean(v: unknown, def: boolean): boolean { return v === undefined ? def : Boolean(v); }

@Controller('api/aggregator')
@UseGuards(JwtAuthGuard, PermGuard)
export class AggregatorController {
  constructor(private readonly agg: AggregatorService) {}

  // ─── Channels ──────────────────────────────────────────────────────────────

  @Get('channels')
  @Perm('aggregator.view')
  listChannels(@Query('channel') channel: AggregatorChannelType | undefined) {
    return this.agg.listChannels(channel);
  }

  @Get('channels/:id')
  @Perm('aggregator.view')
  getChannel(@Param('id') id: string) {
    return this.agg.getChannel(id);
  }

  @Post('channels')
  @Perm('aggregator.edit')
  createChannel(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.agg.createChannel({
      channel: b['channel'] as AggregatorChannelType,
      name: requireBodyString(b['name'], ''),
      api_key: requireBodyString(b['api_key'], ''),
      api_secret: requireBodyString(b['api_secret'], ''),
      webhook_url: requireBodyString(b['webhook_url'], ''),
      direct_to_kitchen: requireBodyBoolean(b['direct_to_kitchen'], false),
    }, user.sub);
  }

  @Patch('channels/:id')
  @Perm('aggregator.edit')
  updateChannel(@Param('id') id: string, @Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.agg.updateChannel(id, {
      name: b['name'],
      api_key: b['api_key'],
      api_secret: b['api_secret'],
      webhook_url: b['webhook_url'],
      is_active: b['is_active'],
      direct_to_kitchen: b['direct_to_kitchen'],
    }, user.sub);
  }

  @Delete('channels/:id')
  @Perm('aggregator.edit')
  deleteChannel(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.agg.deleteChannel(id, user.sub);
  }

  // ─── Aggregator Orders ────────────────────────────────────────────────────

  @Get('orders')
  @Perm('aggregator.view')
  listOrders(@Query('channel') channel: AggregatorChannelType | undefined) {
    return this.agg.listAggregatorOrders(channel);
  }

  @Get('orders/:id')
  @Perm('aggregator.view')
  getOrder(@Param('id') id: string) {
    return this.agg.getAggregatorOrder(id);
  }

  // ─── Integration Events ───────────────────────────────────────────────────

  @Get('events')
  @Perm('aggregator.view')
  listEvents(
    @Query('channel') channel: AggregatorChannelType | undefined,
    @Query('processed') processed: string | undefined,
  ) {
    return this.agg.listIntegrationEvents(
      channel,
      processed === 'true' ? true : processed === 'false' ? false : undefined,
    );
  }

  // ─── Order Management ─────────────────────────────────────────────────────

  @Post('orders/:id/accept')
  @Perm('aggregator.order_manage')
  acceptOrder(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.agg.acceptOrder(id, user.sub);
  }

  @Post('orders/:id/reject')
  @Perm('aggregator.order_manage')
  rejectOrder(@Param('id') id: string, @Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.agg.rejectOrder(id, b['reason'] ?? null, user.sub);
  }

  @Post('orders/:id/cancel')
  @Perm('aggregator.order_manage')
  cancelOrder(@Param('id') id: string, @Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.agg.cancelOrder(id, b['reason'] ?? null, user.sub);
  }

  // ─── Menu channel availability ────────────────────────────────────────────

  @Get('menu-availability')
  @Perm('aggregator.view')
  listMenuAvailability(@Query('menu_item_id') menuItemId: string | undefined) {
    return this.agg.listMenuChannelAvailability(menuItemId);
  }

  @Post('menu-availability')
  @Perm('aggregator.edit')
  setMenuAvailability(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    try {
      return this.agg.setMenuChannelAvailability(
        b['menu_item_id'],
        b['channel'] as AggregatorChannelType,
        b['is_available'],
        user.sub,
      );
    } catch (e: any) {
      throw new BadRequestException(e.message || 'Unknown error');
    }
  }

  // ─── Kitchen section assignment ───────────────────────────────────────────

  @Post('orders/:id/kitchen-section')
  @Perm('aggregator.order_manage')
  assignKitchenSection(@Param('id') id: string, @Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.agg.assignKitchenSection(id, b['section'] ?? null, user.sub);
  }

  // ─── Order status sync ────────────────────────────────────────────────────

  @Post('orders/:id/status')
  @Perm('aggregator.order_manage')
  updateOrderStatus(@Param('id') id: string, @Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.agg.updateOrderStatus(id, b['status'] as AggregatorOrderStatus, user.sub);
  }
}
