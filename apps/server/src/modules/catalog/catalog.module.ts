import { Global, Module, forwardRef } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { EventsModule } from '../events/events.module';
import { SettingsModule } from '../settings/settings.module';
import {
  BillingConfigController, BrandingController, CashflowController, ExpensesController, HoldsController, OffersController, OpsConfigController, RefundsController, ReportsController,
} from './catalog.controller';
import { BillingConfigService } from './billing-config.service';
import { CashflowService } from './cashflow.service';
import { RefundsService } from './refunds.service';
import { BrandingService } from './branding.service';
import { OpsConfigService } from './ops-config.service';
import { HoldsService } from './holds.service';
import { ExpensesService } from './expenses.service';
import { ReportsService } from './reports.service';

/** The billing lists and rules the owner edits, plus offers, refunds, the day-end money and how the shop looks on paper. */
@Global()
@Module({
  imports: [forwardRef(() => BillingModule), SettingsModule, EventsModule],
  providers: [BillingConfigService, CashflowService, RefundsService, BrandingService, OpsConfigService, HoldsService, ExpensesService, ReportsService],
  controllers: [BillingConfigController, OffersController, RefundsController, CashflowController, BrandingController, HoldsController, OpsConfigController, ExpensesController, ReportsController],
  exports: [BillingConfigService, CashflowService, RefundsService, BrandingService, OpsConfigService, HoldsService, ExpensesService, ReportsService],
})
export class CatalogModule {}
