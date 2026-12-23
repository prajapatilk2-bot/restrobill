import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
/** What the download needs from the HTTP answer (the full type belongs to the web framework). */
interface FileReply { setHeader(name: string, value: string): void; send(body: Buffer): void }
import { BRANDING_CONFIG_KEYS, OPS_CONFIG_KEYS, type BillingConfig, type BrandingConfig, type Expense, type Hold, type Offer, type OpsConfig, type RecurringExpense, type ReportFilters, type ReportResult } from '@restrobill/shared';
import { CurrentUser } from '../auth/guards';
import type { JwtPayload } from '../auth/auth.service';
import { Perm, PermGuard } from '../access/perm.guard';
import { PermissionsService, type AuthorizedRequest } from '../access/permissions.service';
import { BillingConfigService } from './billing-config.service';
import { CashflowService, type DayEnd } from './cashflow.service';
import { RefundsService, type RefundInput, type RefundRecord } from './refunds.service';
import { BrandingService } from './branding.service';
import { HoldsService } from './holds.service';
import { OpsConfigService } from './ops-config.service';
import { ExpensesService } from './expenses.service';
import { ReportsService } from './reports.service';
import { fileName, toCsv, toPdf, toXlsx } from './report-export';
import { AuditService } from '../access/audit.service';

@Controller('api/billing-config')
@UseGuards(PermGuard)
export class BillingConfigController {
  constructor(private readonly config: BillingConfigService) {}

  /** Every screen needs these lists (order types, payment modes, tax rules), so any logged-in person may read them. */
  @Get() @Perm()
  all(): BillingConfig { return this.config.all(); }

  @Put(':part') @Perm('settings.general')
  save(@CurrentUser() u: JwtPayload, @Param('part') part: keyof BillingConfig, @Body() body: { value: unknown }): BillingConfig {
    return this.config.save(u, part, body.value);
  }
}

@Controller('api/offers')
@UseGuards(PermGuard)
export class OffersController {
  constructor(private readonly config: BillingConfigService) {}

  /** The POS needs the live offers to show them while billing. */
  @Get() @Perm()
  list(@Query('all') all?: string): Offer[] {
    const offers = this.config.listOffers();
    return all === 'true' ? offers : offers.filter((o) => o.enabled);
  }

  @Post() @Perm('offers.manage')
  add(@CurrentUser() u: JwtPayload, @Body() body: Partial<Offer>): Offer { return this.config.saveOffer(u, null, body); }

  @Put(':id') @Perm('offers.manage')
  edit(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() body: Partial<Offer>): Offer { return this.config.saveOffer(u, id, body); }

  @Delete(':id') @Perm('offers.manage')
  remove(@CurrentUser() u: JwtPayload, @Param('id') id: string): { ok: true } { this.config.removeOffer(u, id); return { ok: true }; }
}

@Controller('api/refunds')
@UseGuards(PermGuard)
export class RefundsController {
  constructor(
    private readonly refunds: RefundsService,
    private readonly perms: PermissionsService,
  ) {}

  @Get() @Perm('bill.view')
  list(@Query('from') from?: string, @Query('to') to?: string): RefundRecord[] { return this.refunds.list(from, to); }

  @Get('bill/:billId') @Perm('bill.view')
  forBill(@Param('billId') billId: string): RefundRecord[] { return this.refunds.listForBill(billId); }

  @Post('bill/:billId') @Perm()
  async create(@CurrentUser() u: JwtPayload, @Req() req: AuthorizedRequest, @Param('billId') billId: string, @Body() body: RefundInput): Promise<RefundRecord> {
    // the person's refund limit is checked against the real amount, before anything is written
    await this.perms.authorize(req, 'bill.refund', { amount: this.refunds.amountOf(billId, body) });
    return this.refunds.create(u, billId, body);
  }
}

@Controller('api/cashflow')
@UseGuards(PermGuard)
export class CashflowController {
  constructor(private readonly cash: CashflowService) {}

  /** The shop's "today" (in its own timezone), so the screen never guesses from the browser's clock. */
  @Get('today') @Perm('reports.cashflow')
  today(): { day: string } { return { day: this.cash.today() }; }

  @Get(':day') @Perm('reports.cashflow')
  day(@Param('day') day: string): DayEnd { return this.cash.day(day); }

  @Post(':day/opening') @Perm('cash.manage')
  opening(@CurrentUser() u: JwtPayload, @Param('day') day: string, @Body() body: { opening: number }): DayEnd {
    return this.cash.setOpening(u, day, body.opening);
  }

  @Post(':day/close') @HttpCode(200) @Perm('cash.manage')
  close(@CurrentUser() u: JwtPayload, @Param('day') day: string, @Body() body: { counted: Record<string, number>; note?: string }): DayEnd {
    return this.cash.close(u, day, body.counted ?? {}, body.note);
  }
}

/**
 * How the shop looks on paper: the business details, the bill design, the kitchen ticket design, the rules for
 * changing an order, and the UPI ids.
 *
 * Everybody who is logged in may READ these (the POS needs the UPI id and the layout to show a preview), but the
 * gateway key is never sent out. Changing anything needs the "settings.general" permission and is written in the
 * audit log.
 */
@Controller('api/branding')
@UseGuards(PermGuard)
export class BrandingController {
  constructor(private readonly branding: BrandingService) {}

  @Get() @Perm()
  all(): BrandingConfig { return this.branding.publicConfig(); }

  @Get('upi/state') @Perm()
  upiState(): { upi: BrandingConfig['upi']; failures: number } {
    return { upi: this.branding.publicConfig().upi, failures: this.branding.failures() };
  }

  @Put(':part') @Perm('settings.general')
  save(@CurrentUser() u: JwtPayload, @Param('part') part: string, @Body() body: unknown): BrandingConfig {
    if (!(part in BRANDING_CONFIG_KEYS)) throw new BadRequestException('There is no such setting.');
    return this.branding.save(u, part as keyof BrandingConfig, body);
  }

  /** The cashier presses "Use the backup UPI id". Allowed to anybody who may take payments. */
  @Post('upi/use/:which') @HttpCode(200) @Perm('payment.record')
  useUpi(@CurrentUser() u: JwtPayload, @Param('which') which: string): BrandingConfig['upi'] {
    return this.branding.useUpi(u, which === 'backup' ? 'backup' : 'primary');
  }

  /** The guest's UPI app did not pay. Counted, so the backup id can take over by itself. */
  @Post('upi/failed') @HttpCode(200) @Perm('payment.record')
  failed(@CurrentUser() u: JwtPayload): { failures: number; switched: boolean; upi: BrandingConfig['upi'] } {
    const r = this.branding.noteFailure(u);
    return { ...r, upi: this.branding.publicConfig().upi };
  }
}

/**
 * Holding a table or a whole service. Anybody logged in may SEE what is held (the waiter app needs it); putting a hold
 * on or lifting one needs its own permission, and each is written in the audit log with who and why.
 */
@Controller('api/holds')
@UseGuards(PermGuard)
export class HoldsController {
  constructor(
    private readonly holds: HoldsService,
    private readonly billing: BillingConfigService,
  ) {}

  @Get() @Perm()
  active(): Hold[] { return this.holds.allActive(); }

  @Get('history') @Perm('table.hold')
  history(): Hold[] { return this.holds.history(); }

  @Post('table/:id') @Perm('table.hold')
  holdTable(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() body: { reason?: string; minutes?: number }): Hold {
    const t = this.holds.tableInfo(id);
    if (t.status !== 'free') throw new BadRequestException(`${t.name} has a guest or is being cleaned, so it can not be held. Free it first.`);
    return this.holds.place(u, { kind: 'table', targetId: id, name: t.name, reason: body?.reason, minutes: body?.minutes });
  }

  @Delete('table/:id') @Perm('table.hold')
  releaseTable(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() body: { note?: string }): Hold {
    return this.holds.release(u, 'table', id, this.holds.tableInfo(id).name, body?.note);
  }

  @Post('service/:id') @Perm('service.hold')
  holdService(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() body: { reason?: string; minutes?: number }): Hold {
    const t = this.billing.orderType(id);
    return this.holds.place(u, { kind: 'service', targetId: id, name: t.name, reason: body?.reason, minutes: body?.minutes });
  }

  @Delete('service/:id') @Perm('service.hold')
  releaseService(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() body: { note?: string }): Hold {
    return this.holds.release(u, 'service', id, this.billing.orderType(id).name, body?.note);
  }
}

/** The settings of phase 4 (holds, expenses, reports). Everybody may read them; changing needs "settings.general". */
@Controller('api/ops-config')
@UseGuards(PermGuard)
export class OpsConfigController {
  constructor(private readonly ops: OpsConfigService) {}

  @Get() @Perm()
  all(): OpsConfig { return this.ops.all(); }

  @Put(':part') @Perm('settings.general')
  save(@CurrentUser() u: JwtPayload, @Param('part') part: string, @Body() body: unknown): OpsConfig {
    if (!(part in OPS_CONFIG_KEYS)) throw new BadRequestException('There is no such setting.');
    return this.ops.save(u, part as keyof OpsConfig, body);
  }
}

/**
 * Expenses. Anybody who may add one can add; an expense above the owner's limit waits for somebody who may approve it
 * (and a person never approves their own). An expense is never edited or deleted: a mistake is cancelled with a reason.
 */
@Controller('api/expenses')
@UseGuards(PermGuard)
export class ExpensesController {
  constructor(
    private readonly expenses: ExpensesService,
    private readonly perms: PermissionsService,
  ) {}

  @Get() @Perm('expenses.add')
  list(@Query('from') from?: string, @Query('to') to?: string, @Query('status') status?: string): Expense[] {
    return this.expenses.list({ from, to, status });
  }

  @Get('recurring') @Perm('expenses.add')
  recurring(): RecurringExpense[] { return this.expenses.listRecurring(); }

  @Get(':id') @Perm('expenses.add')
  one(@Param('id') id: string): Expense { return this.expenses.get(id); }

  @Post() @Perm()
  async add(
    @CurrentUser() u: JwtPayload, @Req() req: AuthorizedRequest,
    @Body() body: { categoryId: string; vendorId?: string | null; amount: number; mode: string; note?: string; photo?: string; day?: string },
  ): Promise<Expense> {
    // the person's own spending limit is checked against the real amount, before anything is written
    await this.perms.authorize(req, 'expenses.add', { amount: Math.round(Number(body?.amount) || 0) });
    return this.expenses.add(u, body);
  }

  @Post(':id/decide') @HttpCode(200) @Perm('expenses.approve')
  decide(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() body: { approve: boolean; note?: string }): Expense {
    return this.expenses.decide(u, id, body?.approve === true, body?.note);
  }

  @Post(':id/void') @HttpCode(200) @Perm('expenses.manage')
  void(@CurrentUser() u: JwtPayload, @Param('id') id: string, @Body() body: { reason: string }): Expense {
    return this.expenses.void(u, id, body?.reason);
  }

  @Post('recurring') @Perm('expenses.manage')
  addRecurring(
    @CurrentUser() u: JwtPayload,
    @Body() body: { categoryId: string; vendorId?: string | null; amount: number; mode: string; note?: string; every: string; startDay?: string },
  ): RecurringExpense {
    return this.expenses.addRecurring(u, body);
  }

  @Post('recurring/:id/stop') @HttpCode(200) @Perm('expenses.manage')
  stopRecurring(@CurrentUser() u: JwtPayload, @Param('id') id: string): RecurringExpense {
    return this.expenses.stopRecurring(u, id);
  }
}

/**
 * Reports. Each report has its own permission, so a cashier can see sales but not who gave discounts. Downloading needs
 * "download a report" as well, and every download is written in the audit log.
 */
@Controller('api/reports')
@UseGuards(PermGuard)
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
  ) {}

  private canOf(req: AuthorizedRequest): (perm: string) => boolean {
    const g = this.perms.accessOf(req.user.sub)?.grants ?? {};
    return (perm) => !!g[perm]?.allow;
  }

  /** Which reports this person may open (the screen shows only these). */
  @Get('kinds') @Perm()
  kinds(@Req() req: AuthorizedRequest): { id: string; label: string; hint: string }[] {
    return this.reports.allowedKinds(this.canOf(req)).map(({ id, label, hint }) => ({ id, label, hint }));
  }

  @Get(':kind') @Perm()
  run(@Req() req: AuthorizedRequest, @Param('kind') kind: string, @Query() q: Record<string, string>): ReportResult {
    return this.reports.run(kind, { from: q.from, to: q.to, source: q.source as ReportFilters['source'], groupBy: q.groupBy }, this.canOf(req));
  }

  @Get(':kind/export') @Perm()
  download(
    @CurrentUser() u: JwtPayload, @Req() req: AuthorizedRequest, @Res() res: FileReply,
    @Param('kind') kind: string, @Query() q: Record<string, string>,
  ): void {
    const can = this.canOf(req);
    if (!can('reports.export')) throw new ForbiddenException({ code: 'no_permission', action: 'reports.export', message: 'You are not allowed to download reports.' });
    const format = q.format === 'xlsx' || q.format === 'pdf' ? q.format : 'csv';
    const result = this.reports.run(kind, { from: q.from, to: q.to, source: q.source as ReportFilters['source'], groupBy: q.groupBy }, can);
    const file = format === 'xlsx' ? toXlsx(result) : format === 'pdf' ? toPdf(result) : toCsv(result);
    const type = format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8';
    this.audit.record({
      user: u, action: 'report.export', entity: 'report', entityId: kind,
      summary: `Downloaded "${result.title}" (${result.from} to ${result.to}) as ${format.toUpperCase()}`,
      after: { kind, from: result.from, to: result.to, format, rows: result.rows.length },
    });
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', `attachment; filename="${fileName(result, format)}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file);
  }
}
