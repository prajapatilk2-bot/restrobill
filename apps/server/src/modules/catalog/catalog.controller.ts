import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { BRANDING_CONFIG_KEYS, type BillingConfig, type BrandingConfig, type Offer } from '@restrobill/shared';
import { CurrentUser } from '../auth/guards';
import type { JwtPayload } from '../auth/auth.service';
import { Perm, PermGuard } from '../access/perm.guard';
import { PermissionsService, type AuthorizedRequest } from '../access/permissions.service';
import { BillingConfigService } from './billing-config.service';
import { CashflowService, type DayEnd } from './cashflow.service';
import { RefundsService, type RefundInput, type RefundRecord } from './refunds.service';
import { BrandingService } from './branding.service';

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
