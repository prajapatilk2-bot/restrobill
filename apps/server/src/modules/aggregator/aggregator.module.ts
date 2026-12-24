import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { EventsModule } from '../events/events.module';
import { OrdersModule } from '../orders/orders.module';
import { MenuModule } from '../menu/menu.module';
import { AggregatorController } from './aggregator.controller';
import { AggregatorService } from './aggregator.service';
import { AggregatorWebhookController } from './aggregator.webhook.controller';

@Module({
  imports: [DatabaseModule, EventsModule, OrdersModule, MenuModule],
  controllers: [AggregatorController, AggregatorWebhookController],
  providers: [AggregatorService],
  exports: [AggregatorService],
})
export class AggregatorModule {}
