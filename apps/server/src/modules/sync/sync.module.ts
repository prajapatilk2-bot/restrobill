import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SettingsModule } from '../settings/settings.module';
import { EventsModule } from '../events/events.module';
import { SyncService } from './sync.service';
import { CloudBackupService } from './cloud-backup.service';
import { SyncController } from './sync.controller';

@Module({
  imports: [AuthModule, SettingsModule, EventsModule],
  providers: [SyncService, CloudBackupService],
  controllers: [SyncController],
  exports: [SyncService],
})
export class SyncModule {}
