import { Perm, PermGuard } from '../access/perm.guard';
import {
  Controller, Get, Post, Patch, Delete, Param, Body, Query, UseGuards, Req, BadRequestException, HttpCode,
} from '@nestjs/common';
import { BillingService, CreateBillInput } from './billing.service';
import { JwtAuthGuard, CurrentUser } from '../auth/guards';
import { PermissionsService, type AuthorizedRequest } from '../access/permissions.service';
import { AuditService } from '../access/audit.service';
import type { JwtPayload } from '../auth/auth.service';
import type { Bill } from '@restrobill/shared';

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
    await this.checkBillPermissions(req, input);
    const discount = this.billing.discountFor(input);
    const bill = this.audit.with(
      () => this.billing.createBill(input),
      (b) => discount && {
        user, action: 'bill.discount', entity: 'bill', entityId: b.id,
        summary: `Discount ${body.discountType === 'percent' ? `${(body.discountValue ?? 0) / 100}%` : `Rs.${((body.discountValue ?? 0) / 100).toFixed(2)}`} on ${b.billNumber} (Rs.${(b.discountAmount / 100).toFixed(2)})`,
        after: { discountType: body.discountType, discountValue: body.discountValue, discountAmount: b.discountAmount, grandTotal: b.grandTotal },
        reason: body.discountNote ?? null,
      },
    );
    this.recordSpecials(user, bill);
    return bill;
  }

  /**
   * A free bill, free items and a bill with no tax are money changes, so each one is written in the audit log with who
   * did it, what it would have cost and why. (The discount is written above, with the bill itself.)
   */
  private recordSpecials(user: JwtPayload, b: Bill): void {
    if (b.complimentaryAmount > 0) {
      this.audit.record({
        user, action: 'bill.complimentary', entity: 'bill', entityId: b.id,
        summary: `${b.complimentary ? 'Whole bill' : 'Some items'} free on ${b.billNumber} (worth Rs.${(b.complimentaryAmount / 100).toFixed(2)})`,
        after: { complimentary: b.complimentary, complimentaryAmount: b.complimentaryAmount, grandTotal: b.grandTotal },
        reason: b.complimentaryReason,
      });
    }
    if (b.nonTax) {
      this.audit.record({
        user, action: 'bill.nonTax', entity: 'bill', entityId: b.id,
        summary: `Bill with no tax: ${b.billNumber} (Rs.${(b.grandTotal / 100).toFixed(2)})`,
        after: { billNumber: b.billNumber, grandTotal: b.grandTotal },
      });
    }
  }

  /** What a bill needs permission for: the discount (with its limit), free items, and a bill with no tax. */
  private async checkBillPermissions(req: AuthorizedRequest, input: CreateBillInput): Promise<void> {
    const discount = this.billing.discountFor(input);
    if (discount) await this.perms.authorize(req, 'bill.discount', discount);
    if (input.complimentary || (input.complimentaryItemIds ?? []).length > 0) {
      await this.perms.authorize(req, 'bill.complimentary', { amount: this.billing.complimentaryValueOf(input) });
    }
    if (input.nonTax) await this.perms.authorize(req, 'bill.nonTax');
    // an offer the owner marked "a manager must approve it"
    if (this.billing.quote(input).offers.some((o) => o.offer.needsApproval)) {
      await this.perms.authorize(req, 'offers.approve');
    }
  }

  /** What the bill would come to, before it is made (the POS shows this live). */
  @Post('quote')
  @HttpCode(200)
  @UseGuards(PermGuard) @Perm('bill.create')
  quote(@Body() body: Omit<CreateBillInput, 'createdByUserId'>, @CurrentUser() user: JwtPayload) {
    const q = this.billing.quote({ ...body, createdByUserId: user.sub });
    return { math: q.math, offers: q.offers.map((o) => ({ id: o.offer.id, name: o.offer.name, discount: o.discount, needsApproval: o.offer.needsApproval })), nonTax: q.nonTax, complimentary: q.complimentary };
  }

  /** Split by item: each part becomes its own bill, with its own number, paid on its own. */
  @Post('split')
  @UseGuards(PermGuard) @Perm('bill.create', 'bill.split')
  async split(@Body() body: Omit<CreateBillInput, 'createdByUserId'> & { parts: { orderItemId: string; portion: number }[][] }, @CurrentUser() user: JwtPayload, @Req() req: AuthorizedRequest) {
    const { parts, ...rest } = body;
    const input: CreateBillInput = { ...rest, createdByUserId: user.sub, createdByRole: user.role };
    await this.checkBillPermissions(req, input);
    const bills = this.billing.createSplitBills(input, { parts });
    for (const b of bills) this.recordSpecials(user, b);
    this.audit.record({
      user, action: 'bill.split', entity: 'bill', entityId: bills[0]?.id ?? '',
      summary: `Split into ${bills.length} bills: ${bills.map((b) => b.billNumber).join(', ')}`,
      after: bills.map((b) => ({ billNumber: b.billNumber, grandTotal: b.grandTotal })),
    });
    return bills;
  }

  /** Share ONE bill between guests (equal parts, percents or fixed amounts). The bill and its tax do not change. */
  @Post(':id/payment-plan')
  @HttpCode(200)
  @UseGuards(PermGuard) @Perm('bill.split')
  paymentPlan(@Param('id') id: string, @Body() body: { kind: 'equal' | 'percent' | 'amount'; values?: number[]; count?: number }, @CurrentUser() user: JwtPayload) {
    const bill = this.billing.setPaymentPlan(id, body.kind, body.values ?? [], body.count ?? (body.values?.length ?? 0) + 1);
    this.audit.record({ user, action: 'bill.split', entity: 'bill', entityId: id, summary: `Shared ${bill.billNumber} between ${bill.paymentPlan?.length ?? 0} people`, after: bill.paymentPlan });
    return bill;
  }

  @Delete(':id/payment-plan')
  @UseGuards(PermGuard) @Perm('bill.split')
  clearPlan(@Param('id') id: string) { return this.billing.clearPaymentPlan(id); }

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
