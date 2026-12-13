import { Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ServeStaticModule } from '@nestjs/serve-static';
import * as path from 'path';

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

const webDistPath = path.join(__dirname, '..', '..', '..', 'web', 'dist');

@Module({
  imports: [
    // Core
    EventEmitterModule.forRoot({ wildcard: false, maxListeners: 50 }),

    // Serve built web apps from /admin, /pos, /waiter
    ServeStaticModule.forRoot({
      rootPath: webDistPath,
      exclude: ['/api/(.*)'],
      serveStaticOptions: {
        fallthrough: true,
      },
    }),

    // Business modules (dependency order: database → events → auth → … → realtime)
    DatabaseModule,
    EventsModule,
    AuthModule,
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
  ],
})
export class AppModule {}
