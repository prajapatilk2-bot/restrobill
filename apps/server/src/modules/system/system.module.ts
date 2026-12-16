import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SettingsModule } from '../settings/settings.module';
import { StatusModule } from '../status/status.module';
import { PrintingModule } from '../printing/printing.module';
import { SyncModule } from '../sync/sync.module';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { BackupService } from './backup.service';
import { UpdateService } from './update.service';
import { SystemController } from './system.controller';
import { SetupController } from './setup.controller';
import { DoctorController, DoctorGuard } from './doctor.controller';

@Module({
  imports: [AuthModule, SettingsModule, StatusModule, PrintingModule, SyncModule, WhatsappModule],
  providers: [BackupService, UpdateService, DoctorGuard],
  controllers: [SystemController, SetupController, DoctorController],
  exports: [BackupService, UpdateService],
})
export class SystemModule {}
