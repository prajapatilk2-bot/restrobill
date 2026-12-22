import { Global, Module, forwardRef } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { BillingConfigController, BrandingController, CashflowController, OffersController, RefundsController } from './catalog.controller';
import { BillingConfigService } from './billing-config.service';
import { CashflowService } from './cashflow.service';
import { RefundsService } from './refunds.service';
import { BrandingService } from './branding.service';

/** The billing lists and rules the owner edits, plus offers, refunds, the day-end money and how the shop looks on paper. */
@Global()
@Module({
  imports: [forwardRef(() => BillingModule)],
  providers: [BillingConfigService, CashflowService, RefundsService, BrandingService],
  controllers: [BillingConfigController, OffersController, RefundsController, CashflowController, BrandingController],
  exports: [BillingConfigService, CashflowService, RefundsService, BrandingService],
})
export class CatalogModule {}
