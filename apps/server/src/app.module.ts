import { Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';

import { DatabaseModule } from './database/database.module';
import { EventsModule } from './modules/events/events.module';
import { AuthModule } from './modules/auth/auth.module';
import { SettingsModule } from './modules/settings/settings.module';
import { TablesModule } from './modules/tables/tables.module';
import { MenuModule } from './modules/menu/menu.module';
import { OrdersModule } from './modules/orders/orders.module';
import { KotModule } from './modules/kot/kot.module';
import { PrintingModule } from './modules/printing/printing.module';
import { BillingModule } from './modules/billing/billing.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { WhatsappModule } from './modules/whatsapp/whatsapp.module';
import { StatusModule } from './modules/status/status.module';
import { RealtimeModule } from './modules/realtime/realtime.module';
import { SyncModule } from './modules/sync/sync.module';
import { CloudModule } from './cloud/cloud.module';
import { AccessModule } from './modules/access/access.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { StandbyModule } from './standby/standby.module';
import { SystemModule } from './modules/system/system.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { AttendanceModule } from './modules/attendance/attendance.module';
import { AggregatorModule } from './modules/aggregator/aggregator.module';

@Module({
  imports: [
    // Core
    EventEmitterModule.forRoot({ wildcard: false, maxListeners: 50 }),

    // Business modules (dependency order: database → events → auth → … → realtime)
    DatabaseModule,
    EventsModule,
    AuthModule,
    AccessModule,
    CatalogModule,
    SettingsModule,
    TablesModule,
    MenuModule,
    OrdersModule,
    PrintingModule,
    KotModule,
    BillingModule,
    PaymentsModule,
    WhatsappModule,
    StatusModule,
    RealtimeModule,
    SyncModule,
    SystemModule,
    CloudModule,
    StandbyModule,
    InventoryModule,
    AttendanceModule,
    AggregatorModule,
  ],
})
export class AppModule {}
