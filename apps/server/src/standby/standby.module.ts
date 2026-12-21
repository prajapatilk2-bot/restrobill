import { Module } from '@nestjs/common';
import { AuthModule } from '../modules/auth/auth.module';
import { SettingsModule } from '../modules/settings/settings.module';
import { PrintingModule } from '../modules/printing/printing.module';
import { WhatsappModule } from '../modules/whatsapp/whatsapp.module';
import { SystemModule } from '../modules/system/system.module';
import { StandbyService } from './standby.service';
import { AgentService } from './agent.service';
import { StandbyPcController } from './standby.controller';
import { LocalStatusController } from './local-status.controller';

/** The shop PC's side of cloud-primary: the standby copy and the print / WhatsApp agent. Inert on the cloud. */
@Module({
  imports: [AuthModule, SettingsModule, PrintingModule, WhatsappModule, SystemModule],
  providers: [StandbyService, AgentService],
  controllers: [StandbyPcController, LocalStatusController],
  exports: [StandbyService, AgentService],
})
export class StandbyModule {}
