import { Perm, PermGuard } from '../access/perm.guard';
import { BadRequestException, Body, Controller, Get, Post, Put, UseGuards } from '@nestjs/common';
import { SyncService, type SyncStatus } from './sync.service';
import { CloudBackupService, type CloudBackupStatus } from './cloud-backup.service';

/** Admin only: pairing, sync status and backup controls. */
@Controller('api/sync')
@UseGuards(PermGuard)
@Perm('settings.cloud')
export class SyncController {
  constructor(
    private readonly sync: SyncService,
    private readonly backup: CloudBackupService,
  ) {}

  @Get('status')
  status(): { sync: SyncStatus; backup: CloudBackupStatus } {
    return { sync: this.sync.getStatus(), backup: this.backup.status() };
  }

  @Post('pair')
  pair(@Body() body: { cloudUrl?: string; code?: string }): Promise<SyncStatus> {
    if (!body?.cloudUrl || !body?.code) throw new BadRequestException('Cloud address and pairing code are required');
    return this.sync.pair(body.cloudUrl, body.code);
  }

  @Post('unpair')
  unpair(): SyncStatus {
    return this.sync.unpair();
  }

  @Post('now')
  now(): SyncStatus {
    this.sync.syncNow();
    return this.sync.getStatus();
  }

  @Put('settings')
  settings(@Body() body: { intervalMinutes?: number }): SyncStatus {
    if (body?.intervalMinutes !== undefined) this.sync.setIntervalMinutes(Number(body.intervalMinutes));
    return this.sync.getStatus();
  }

  @Get('dead-letters')
  dead() {
    return this.sync.listDeadLetters();
  }

  @Post('dead-letters/retry')
  retry(): { requeued: number } {
    return { requeued: this.sync.retryDeadLetters() };
  }

  @Put('backup/password')
  setPassword(@Body() body: { password?: string }): CloudBackupStatus {
    this.backup.setPassword(body?.password ?? '');
    return this.backup.status();
  }

  @Post('backup/now')
  backupNow(): Promise<CloudBackupStatus> {
    return this.backup.backupNow();
  }
}
