import { Controller, Get, Post, Param, UseGuards } from '@nestjs/common';
import { KotService } from './kot.service';
import { JwtAuthGuard } from '../auth/guards';

@Controller('api/kots')
@UseGuards(JwtAuthGuard)
export class KotController {
  constructor(private readonly kot: KotService) {}

  @Get('order/:orderId')
  listForOrder(@Param('orderId') orderId: string) {
    return this.kot.listKots(orderId);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.kot.getKot(id);
  }

  @Post(':id/reprint')
  reprint(@Param('id') id: string) {
    return this.kot.reprintKot(id);
  }
}
