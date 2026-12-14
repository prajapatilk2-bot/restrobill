import { Module } from '@nestjs/common';
import { WhatsappService } from './whatsapp.service';
import { WhatsappController } from './whatsapp.controller';
import { EventsModule } from '../events/events.module';
import { BillingModule } from '../billing/billing.module';
import { SettingsModule } from '../settings/settings.module';

@Module({
  imports: [EventsModule, BillingModule, SettingsModule],
  providers: [WhatsappService],
  controllers: [WhatsappController],
  exports: [WhatsappService],
})
export class WhatsappModule {}
