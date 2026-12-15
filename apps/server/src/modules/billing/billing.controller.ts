import {
  Controller, Get, Post, Patch, Param, Body, Query, UseGuards,
} from '@nestjs/common';
import { BillingService, CreateBillInput } from './billing.service';
import { JwtAuthGuard, RolesGuard, Roles, CurrentUser } from '../auth/guards';
import type { JwtPayload } from '../auth/auth.service';

@Controller('api/bills')
@UseGuards(JwtAuthGuard)
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  list(@Query('limit') limit?: string, @Query('tableId') tableId?: string, @Query('since') since?: string) {
    return this.billing.listBills(limit ? parseInt(limit, 10) : 50, tableId, since);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.billing.getBill(id);
  }

  @Post()
  @UseGuards(RolesGuard) @Roles('admin', 'cashier')
  create(@Body() body: Omit<CreateBillInput, 'createdByUserId' | 'createdByRole'>, @CurrentUser() user: JwtPayload) {
    return this.billing.createBill({ ...body, createdByUserId: user.sub, createdByRole: user.role });
  }

  @Post(':id/void')
  @UseGuards(RolesGuard) @Roles('admin', 'cashier')
  void(
    @Param('id') id: string,
    @Body() body: { reason: string },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billing.voidBill(id, body.reason, user.sub);
  }

  @Post(':id/reissue')
  @UseGuards(RolesGuard) @Roles('admin', 'cashier')
  reissue(
    @Param('id') id: string,
    @Body() body: { reason: string },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billing.reissueBillSimple(id, body.reason, user.sub);
  }

  @Post(':id/payments')
  @UseGuards(RolesGuard) @Roles('admin', 'cashier')
  addPayment(
    @Param('id') id: string,
    @Body() body: { method: string; amount: number; upiRef?: string },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billing.addPayment(id, body.method, body.amount, user.sub, body.upiRef);
  }

  @Post(':id/payments/:paymentId/confirm')
  @UseGuards(RolesGuard) @Roles('admin', 'cashier')
  confirmPayment(
    @Param('id') id: string,
    @Param('paymentId') paymentId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billing.confirmPayment(id, paymentId, user.sub);
  }

  @Post(':id/print')
  @UseGuards(RolesGuard) @Roles('admin', 'cashier')
  print(@Param('id') id: string, @Query('reprint') reprint?: string) {
    return this.billing.printBill(id, reprint === 'true');
  }
}
