import { Perm, PermGuard } from '../access/perm.guard';
import { Body, Controller, Get, Post, Put, UseGuards } from '@nestjs/common';
import { BackupService } from './backup.service';
import { UpdateService } from './update.service';
import { appVersion, dataDir, isInstalled } from '../../version';

/** Admin only: backups, restore and software updates. */
@Controller('api/system')
@UseGuards(PermGuard)
@Perm('settings.system')
export class SystemController {
  constructor(
    private readonly backups: BackupService,
    private readonly updates: UpdateService,
  ) {}

  @Get('info')
  info() {
    return { version: appVersion(), installed: isInstalled(), dataDir: dataDir(), uptimeSeconds: Math.round(process.uptime()) };
  }

  @Get('backups')
  list() {
    return this.backups.list();
  }

  @Post('backups')
  backupNow() {
    return this.backups.backupNow('manual');
  }

  @Post('backups/restore')
  restore(@Body() body: { name?: string }) {
    return this.backups.restore(String(body?.name ?? ''));
  }

  @Get('update')
  updateStatus() {
    return this.updates.status();
  }

  @Post('update/check')
  check() {
    return this.updates.check();
  }

  @Post('update/apply')
  apply() {
    return this.updates.apply();
  }

  @Put('update/settings')
  setUrl(@Body() body: { manifestUrl?: string }) {
    this.updates.setManifestUrl(String(body?.manifestUrl ?? ''));
    return this.updates.status();
  }
}
