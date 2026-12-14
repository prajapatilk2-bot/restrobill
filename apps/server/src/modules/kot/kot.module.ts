import { Module } from '@nestjs/common';
import { KotService } from './kot.service';
import { KotController } from './kot.controller';
import { EventsModule } from '../events/events.module';
import { PrintingModule } from '../printing/printing.module';
import { SettingsModule } from '../settings/settings.module';

@Module({
  imports: [EventsModule, PrintingModule, SettingsModule],
  providers: [KotService],
  controllers: [KotController],
  exports: [KotService],
})
export class KotModule {}
