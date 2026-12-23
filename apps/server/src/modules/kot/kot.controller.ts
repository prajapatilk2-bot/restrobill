import { Perm, PermGuard } from '../access/perm.guard';
import { Controller, Get, Post, Param, UseGuards } from '@nestjs/common';
import { KotService } from './kot.service';
import { JwtAuthGuard } from '../auth/guards';

@Controller('api/kots')
@UseGuards(JwtAuthGuard)
export class KotController {
  constructor(private readonly kot: KotService) {}

  /** Kitchen screen: tickets not marked Ready yet */
  @Get('open')
  listOpen() {
    return this.kot.listOpen();
  }

  @Get('order/:orderId')
  listForOrder(@Param('orderId') orderId: string) {
    return this.kot.listKots(orderId);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.kot.getKot(id);
  }

  @Post(':id/ready')
  @UseGuards(PermGuard) @Perm('kitchen.app')
  ready(@Param('id') id: string) {
    return this.kot.markReady(id);
  }

  @Post(':id/reprint')
  @UseGuards(PermGuard) @Perm('kot.reprint')
  reprint(@Param('id') id: string) {
    return this.kot.reprintKot(id);
  }
}
