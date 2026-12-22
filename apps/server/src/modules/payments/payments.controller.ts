import { Perm, PermGuard } from '../access/perm.guard';
import {
  Controller, Get, Post, Param, Body, Query, UseGuards,
} from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { JwtAuthGuard, CurrentUser } from '../auth/guards';
import type { JwtPayload } from '../auth/auth.service';
import type { PaymentMethod } from '@restrobill/shared';

@Controller('api/payments')
@UseGuards(JwtAuthGuard)
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('bill/:billId')
  listForBill(@Param('billId') billId: string) {
    return this.payments.listForBill(billId);
  }

  @Post('bill/:billId')
  @UseGuards(PermGuard) @Perm('payment.record')
  create(
    @Param('billId') billId: string,
    @Body() body: { method: PaymentMethod; amount: number; upiRef?: string },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.payments.createPayment(billId, body.method, body.amount, body.upiRef, user.sub);
  }

  @Post(':id/confirm')
  @UseGuards(PermGuard) @Perm('payment.record')
  confirm(
    @Param('id') id: string,
    @Body() body: { upiRef?: string },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.payments.confirmPayment(id, user.sub, body.upiRef);
  }

  @Get('upi-qr')
  @UseGuards(PermGuard) @Perm('payment.record')
  upiQr(@Query('billId') billId: string, @Query('amount') amount: string) {
    return this.payments.generateUpiQr(billId, parseInt(amount, 10));
  }

  @Get('waiter-qr')
  waiterQr(@Query('url') url: string) {
    return this.payments.generateWaiterUrlQr(url);
  }
}
