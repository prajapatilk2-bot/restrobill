import { Module } from '@nestjs/common';
import { OrdersService } from './orders.service';
import { OrdersController } from './orders.controller';
import { EventsModule } from '../events/events.module';
import { TablesModule } from '../tables/tables.module';
import { MenuModule } from '../menu/menu.module';
import { KotModule } from '../kot/kot.module';

@Module({
  imports: [EventsModule, TablesModule, MenuModule, KotModule],
  providers: [OrdersService],
  controllers: [OrdersController],
  exports: [OrdersService],
})
export class OrdersModule {}
