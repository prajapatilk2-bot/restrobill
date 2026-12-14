import { Module } from '@nestjs/common';
import { BillingService } from './billing.service';
import { BillingController } from './billing.controller';
import { EventsModule } from '../events/events.module';
import { SettingsModule } from '../settings/settings.module';
import { PrintingModule } from '../printing/printing.module';
import { OrdersModule } from '../orders/orders.module';

@Module({
  imports: [EventsModule, SettingsModule, PrintingModule, OrdersModule],
  providers: [BillingService],
  controllers: [BillingController],
  exports: [BillingService],
})
export class BillingModule {}
