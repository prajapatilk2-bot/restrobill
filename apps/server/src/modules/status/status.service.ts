import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import * as net from 'net';
import { DatabaseService } from '../../database/database.service';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { PrinterSetupService } from '../printing/printer-setup.service';
import type { SystemStatus, StatusLevel } from '@restrobill/shared';

@Injectable()
export class StatusService {
  private readonly logger = new Logger(StatusService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly whatsapp: WhatsappService,
    private readonly printerSetup: PrinterSetupService,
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

  /** Kitchen printer: for a network printer we really try to connect; the other kinds are checked when something prints. */
  private async checkPrinter(): Promise<{ level: StatusLevel; detail: string }> {
    const slot = this.printerSetup.get().kitchen;
    switch (slot.connection) {
      case 'screen': return { level: 'ok', detail: 'Kitchen screen only' };
      case 'browser': return { level: 'ok', detail: 'Prints from the browser' };
      case 'windows': return slot.windowsPrinter ? { level: 'ok', detail: `Windows printer: ${slot.windowsPrinter}` } : { level: 'warn', detail: 'Printer not set up' };
      case 'serial': return slot.comPort ? { level: 'ok', detail: `COM port ${slot.comPort}` } : { level: 'warn', detail: 'Printer not set up' };
      default: break;
    }
    if (!slot.host) return { level: 'warn', detail: 'Printer not set up (Admin → Printer Setup)' };
    return new Promise((resolve) => {
      const socket = new net.Socket();
      const timeout = setTimeout(() => {
        socket.destroy();
        resolve({ level: 'error', detail: `${slot.host}:${slot.port} timeout` });
      }, 3000);
      socket.connect(slot.port, slot.host, () => {
        clearTimeout(timeout);
        socket.destroy();
        resolve({ level: 'ok', detail: `${slot.host}:${slot.port} reachable` });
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
