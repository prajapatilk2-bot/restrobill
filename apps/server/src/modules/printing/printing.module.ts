import { Module } from '@nestjs/common';
import { PrintingService } from './printing.service';
import { PrintingController } from './printing.controller';
import { PrinterSetupService } from './printer-setup.service';
import { EventsModule } from '../events/events.module';
import { SettingsModule } from '../settings/settings.module';

@Module({
  imports: [EventsModule, SettingsModule],
  providers: [PrintingService, PrinterSetupService],
  controllers: [PrintingController],
  exports: [PrintingService, PrinterSetupService],
})
export class PrintingModule {}
