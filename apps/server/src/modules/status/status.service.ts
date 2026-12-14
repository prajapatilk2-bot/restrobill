import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import { DatabaseService } from '../../database/database.service';
import { SettingsService } from '../settings/settings.service';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import type { SystemStatus, StatusLevel } from '@restrobill/shared';

@Injectable()
export class StatusService {
  private readonly logger = new Logger(StatusService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly settings: SettingsService,
    private readonly whatsapp: WhatsappService,
  ) {}

  async getStatus(): Promise<SystemStatus> {
    const [dbStatus, printerStatus, internetStatus] = await Promise.all([
      this.checkDatabase(),
      this.checkPrinter(),
      this.checkInternet(),
    ]);

    return {
      server: { level: 'ok', detail: 'Running' },
      database: dbStatus,
      printer: printerStatus,
      whatsapp: {
        level: this.whatsapp.isConnected ? 'ok' : 'warn',
        detail: this.whatsapp.isConnected ? 'Connected' : 'Not connected – scan QR in admin',
      },
      internet: internetStatus,
      checkedAt: new Date().toISOString(),
    };
  }

  private checkDatabase(): { level: StatusLevel; detail: string } {
    try {
      const ok = this.db.integrityCheck();
      return ok
        ? { level: 'ok', detail: 'Integrity OK' }
        : { level: 'error', detail: 'Integrity check FAILED' };
    } catch (err) {
      return { level: 'error', detail: (err as Error).message };
    }
  }

  private async checkPrinter(): Promise<{ level: StatusLevel; detail: string }> {
    const s = this.settings.get();
    if (!s.printerHost) {
      return { level: 'warn', detail: 'Printer host not configured' };
    }
    return new Promise((resolve) => {
      const { net } = require('net') as { net: typeof import('net') };
      const socket = new (require('net').Socket as typeof import('net').Socket)();
      const timeout = setTimeout(() => {
        socket.destroy();
        resolve({ level: 'error', detail: `${s.printerHost}:${s.printerPort} timeout` });
      }, 3000);

      socket.connect(s.printerPort, s.printerHost, () => {
        clearTimeout(timeout);
        socket.destroy();
        resolve({ level: 'ok', detail: `${s.printerHost}:${s.printerPort} reachable` });
      });

      socket.on('error', (err: Error) => {
        clearTimeout(timeout);
        resolve({ level: 'error', detail: err.message });
      });
    });
  }

  private checkInternet(): Promise<{ level: StatusLevel; detail: string }> {
    return new Promise((resolve) => {
      const req = https.get('https://api.github.com', { timeout: 5000 }, (res) => {
        resolve({ level: 'ok', detail: `HTTP ${res.statusCode}` });
        req.destroy();
      });
      req.on('error', () => resolve({ level: 'warn', detail: 'No internet (offline mode)' }));
      req.on('timeout', () => { req.destroy(); resolve({ level: 'warn', detail: 'Internet timeout' }); });
    });
  }
}
