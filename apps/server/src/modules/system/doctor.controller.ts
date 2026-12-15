import { CanActivate, Controller, ExecutionContext, Get, Injectable, NotFoundException, Post, UseGuards } from '@nestjs/common';
import * as crypto from 'crypto';
import { StatusService } from '../status/status.service';
import { PrintingService } from '../printing/printing.service';
import { SyncService } from '../sync/sync.service';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { UpdateService } from './update.service';
import { appVersion } from '../../version';

/** Only RestroBill Doctor on this same PC may call these: loopback address + the secret DOCTOR_KEY from the .env file. */
@Injectable()
export class DoctorGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const key = process.env.DOCTOR_KEY;
    if (!key) throw new NotFoundException();
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; socket: { remoteAddress?: string } }>();
    const ip = req.socket.remoteAddress ?? '';
    const local = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
    const given = Buffer.from(String(req.headers['x-doctor-key'] ?? ''));
    const want = Buffer.from(key);
    if (!local || given.length !== want.length || !crypto.timingSafeEqual(given, want)) throw new NotFoundException();
    return true;
  }
}

@Controller('api/doctor')
@UseGuards(DoctorGuard)
export class DoctorController {
  constructor(
    private readonly status: StatusService,
    private readonly printing: PrintingService,
    private readonly sync: SyncService,
    private readonly whatsapp: WhatsappService,
    private readonly updates: UpdateService,
  ) {}

  @Get('info')
  async info() {
    const s = this.sync.getStatus();
    return {
      version: appVersion(),
      sync: { paired: s.paired, state: s.state, lastError: s.lastError, lastSuccessAt: s.lastSuccessAt, pendingChanges: s.pendingChanges },
      whatsappConnected: this.whatsapp.isConnected,
      update: this.updates.status(),
      status: await this.status.getStatus(),
    };
  }

  @Post('test-print')
  async testPrint(): Promise<{ ok: boolean; message: string }> {
    const job = await this.printing.testPrint();
    for (let i = 0; i < 16; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const j = this.printing.getJob(job.id);
      if (j.waitingForBrowser) return { ok: true, message: 'The printer is set to print from the browser; the test page is waiting there.' };
      if (j.status === 'done') return { ok: true, message: 'The printer accepted the test page.' };
      if (j.status === 'failed') return { ok: false, message: j.lastError ?? 'The printer did not accept the page.' };
    }
    return { ok: false, message: 'The printer did not answer in time.' };
  }
}
