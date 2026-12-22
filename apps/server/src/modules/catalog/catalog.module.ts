import { Global, Module, forwardRef } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { BillingConfigController, CashflowController, OffersController, RefundsController } from './catalog.controller';
import { BillingConfigService } from './billing-config.service';
import { CashflowService } from './cashflow.service';
import { RefundsService } from './refunds.service';

/** The billing lists and rules the owner edits, plus offers, refunds and the day-end money. */
@Global()
@Module({
  imports: [forwardRef(() => BillingModule)],
  providers: [BillingConfigService, CashflowService, RefundsService],
  controllers: [BillingConfigController, OffersController, RefundsController, CashflowController],
  exports: [BillingConfigService, CashflowService, RefundsService],
})
export class CatalogModule {}
