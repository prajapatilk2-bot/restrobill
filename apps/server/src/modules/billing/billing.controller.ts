import { Perm, PermGuard } from '../access/perm.guard';
import {
  Controller, Get, Post, Patch, Param, Body, Query, UseGuards, Req, BadRequestException,
} from '@nestjs/common';
import { BillingService, CreateBillInput } from './billing.service';
import { JwtAuthGuard, CurrentUser } from '../auth/guards';
import { PermissionsService, type AuthorizedRequest } from '../access/permissions.service';
import { AuditService } from '../access/audit.service';
import type { JwtPayload } from '../auth/auth.service';

@Controller('api/bills')
@UseGuards(JwtAuthGuard)
export class BillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @UseGuards(PermGuard) @Perm('bill.view')
  list(@Query('limit') limit?: string, @Query('tableId') tableId?: string, @Query('since') since?: string) {
    return this.billing.listBills(limit ? parseInt(limit, 10) : 50, tableId, since);
  }

  @Get(':id')
  @UseGuards(PermGuard) @Perm('bill.view')
  get(@Param('id') id: string) {
    return this.billing.getBill(id);
  }

  @Post()
  @UseGuards(PermGuard) @Perm('bill.create')
  async create(@Body() body: Omit<CreateBillInput, 'createdByUserId' | 'createdByRole'>, @CurrentUser() user: JwtPayload, @Req() req: AuthorizedRequest) {
    const input: CreateBillInput = { ...body, createdByUserId: user.sub, createdByRole: user.role };
    // a discount needs its own permission, inside the person's limit (or a manager's approval)
    const discount = this.billing.discountFor(input);
    if (discount) await this.perms.authorize(req, 'bill.discount', discount);
    return this.audit.with(
      () => this.billing.createBill(input),
      (b) => discount && {
        user, action: 'bill.discount', entity: 'bill', entityId: b.id,
        summary: `Discount ${body.discountType === 'percent' ? `${(body.discountValue ?? 0) / 100}%` : `Rs.${((body.discountValue ?? 0) / 100).toFixed(2)}`} on ${b.billNumber} (Rs.${(b.discountAmount / 100).toFixed(2)})`,
        after: { discountType: body.discountType, discountValue: body.discountValue, discountAmount: b.discountAmount, grandTotal: b.grandTotal },
        reason: body.discountNote ?? null,
      },
    );
  }

  @Post(':id/void')
  @UseGuards(PermGuard) @Perm('bill.void')
  void(
    @Param('id') id: string,
    @Body() body: { reason: string },
    @CurrentUser() user: JwtPayload,
  ) {
    const reason = needReason(body?.reason);
    const before = this.billing.getBill(id);
    return this.audit.with(
      () => this.billing.voidBill(id, reason, user.sub),
      (b) => ({ user, action: 'bill.void', entity: 'bill', entityId: id, summary: `Voided ${b.billNumber} (Rs.${(b.grandTotal / 100).toFixed(2)})`, before: { status: before.status }, after: { status: b.status }, reason }),
    );
  }

  @Post(':id/reissue')
  @UseGuards(PermGuard) @Perm('bill.void')
  reissue(
    @Param('id') id: string,
    @Body() body: { reason: string },
    @CurrentUser() user: JwtPayload,
  ) {
    const reason = needReason(body?.reason);
    const before = this.billing.getBill(id);
    return this.audit.with(
      () => this.billing.reissueBillSimple(id, reason, user.sub),
      (b) => ({ user, action: 'bill.reissue', entity: 'bill', entityId: id, summary: `Voided ${before.billNumber} and made ${b.billNumber} instead`, before: { billNumber: before.billNumber, grandTotal: before.grandTotal }, after: { billNumber: b.billNumber, grandTotal: b.grandTotal }, reason }),
    );
  }

  @Post(':id/payments')
  @UseGuards(PermGuard) @Perm('payment.record')
  addPayment(
    @Param('id') id: string,
    @Body() body: { method: string; amount: number; upiRef?: string },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billing.addPayment(id, body.method, body.amount, user.sub, body.upiRef);
  }

  @Post(':id/payments/:paymentId/confirm')
  @UseGuards(PermGuard) @Perm('payment.record')
  confirmPayment(
    @Param('id') id: string,
    @Param('paymentId') paymentId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billing.confirmPayment(id, paymentId, user.sub);
  }

  @Post(':id/print')
  @UseGuards(PermGuard)
  async print(@Param('id') id: string, @Req() req: AuthorizedRequest, @Query('reprint') reprint?: string) {
    // the first print of a bill belongs to making it; printing it again is its own permission
    await this.perms.authorize(req, reprint === 'true' ? 'bill.reprint' : 'bill.create');
    return this.billing.printBill(id, reprint === 'true');
  }
}

function needReason(r: unknown): string {
  const v = String(r ?? '').trim();
  if (!v) throw new BadRequestException('Write a reason.');
  return v;
}
