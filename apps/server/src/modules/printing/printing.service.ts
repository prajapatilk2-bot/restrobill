import { Injectable, Logger } from '@nestjs/common';
import * as net from 'net';
import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { exec } from 'child_process';
import { promisify } from 'util';
import { DatabaseService } from '../../database/database.service';

const execAsync = promisify(exec);
import { EventsService } from '../events/events.service';
import { SettingsService } from '../settings/settings.service';
import type { PrintJob } from '@restrobill/shared';

interface PrintJobRow {
  id: string; type: string; reference_id: string; status: string;
  payload: string; attempts: number; last_error: string | null;
  created_at: string; completed_at: string | null; device_id: string;
}

@Injectable()
export class PrintingService {
  private readonly logger = new Logger(PrintingService.name);
  private retryInterval: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    // Retry queued/failed print jobs every 30 seconds
    this.retryInterval = setInterval(() => this.processQueue(), 30_000);
    // Process any pending jobs from before restart
    setTimeout(() => this.processQueue(), 2000);
  }

  onModuleDestroy(): void {
    if (this.retryInterval) clearInterval(this.retryInterval);
  }

  /**
   * Queue a print job. The job is saved to DB first (never lost),
   * then we attempt to print immediately.
   */
  async queueJob(
    type: 'kot' | 'bill' | 'test',
    referenceId: string,
    payload: object,
    rawBytes: Buffer,
  ): Promise<PrintJob> {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    this.db.raw
      .prepare(
        `INSERT INTO print_jobs(id,type,reference_id,status,payload,attempts,created_at,device_id)
         VALUES(?,?,?,'queued',?,0,?,?)`,
      )
      .run(id, type, referenceId, JSON.stringify({ ...payload, _bytes: rawBytes.toString('base64') }), now, this.db.deviceId);

    this.events.emit('print_job.queued', { printJobId: id, type, referenceId });

    // Try immediately, non-blocking
    setImmediate(() => this.attemptPrint(id, rawBytes));

    return this.getJob(id);
  }

  async processQueue(): Promise<void> {
    const jobs = this.db.raw
      .prepare<[], PrintJobRow>(
        `SELECT * FROM print_jobs WHERE status IN ('queued','failed') AND attempts < 10
         ORDER BY created_at LIMIT 20`,
      )
      .all() as PrintJobRow[];

    for (const job of jobs) {
      const payloadObj = JSON.parse(job.payload) as { _bytes?: string };
      const bytes = payloadObj._bytes ? Buffer.from(payloadObj._bytes, 'base64') : Buffer.alloc(0);
      await this.attemptPrint(job.id, bytes);
    }
  }

  private async attemptPrint(jobId: string, bytes: Buffer): Promise<void> {
    // Mark as printing
    this.db.raw
      .prepare(`UPDATE print_jobs SET status='printing', attempts=attempts+1 WHERE id=?`)
      .run(jobId);

    try {
      const s = this.settings.get();
      await this.sendToPhysicalPrinter(s.printerType, s.printerHost, s.printerPort, bytes);

      const now = new Date().toISOString();
      this.db.raw
        .prepare(`UPDATE print_jobs SET status='done', completed_at=?, last_error=NULL WHERE id=?`)
        .run(now, jobId);

      const job = this.db.raw.prepare<[string], PrintJobRow>('SELECT * FROM print_jobs WHERE id=?').get(jobId) as PrintJobRow;
      this.events.emit('print_job.done', {
        printJobId: jobId,
        type: job.type as 'kot' | 'bill' | 'test',
        referenceId: job.reference_id,
      });
      this.logger.log(`Print job done: ${jobId}`);
    } catch (err) {
      const msg = (err as Error).message;
      this.db.raw
        .prepare(`UPDATE print_jobs SET status='failed', last_error=? WHERE id=?`)
        .run(msg, jobId);
      this.events.emit('print_job.failed', {
        printJobId: jobId,
        error: msg,
      });
      this.logger.warn(`Print job failed: ${jobId} – ${msg}`);
    }
  }

  private async sendToPhysicalPrinter(
    type: string,
    host: string,
    port: number,
    data: Buffer,
  ): Promise<void> {
    if (type === 'network') {
      await this.printOverTcp(host, port, data);
    } else {
      // USB printer via Windows raw port – write to a temp file and copy to printer
      // NOT TESTED ON REAL DEVICE – requires Windows raw printer port configured
      await this.printToWindowsPort(data);
    }
  }

  private printOverTcp(host: string, port: number, data: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!host) {
        reject(new Error('Printer host not configured. Set printer_host in settings.'));
        return;
      }

      const socket = new net.Socket();
      const timeout = setTimeout(() => {
        socket.destroy();
        reject(new Error(`Printer ${host}:${port} connection timeout`));
      }, 8000);

      socket.connect(port, host, () => {
        socket.write(data, (err) => {
          clearTimeout(timeout);
          if (err) { socket.destroy(); reject(err); return; }
          // Brief delay so printer can receive all data before we close
          setTimeout(() => { socket.destroy(); resolve(); }, 500);
        });
      });

      socket.on('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });
  }

  private async printToWindowsPort(data: Buffer): Promise<void> {
    if (process.platform !== 'win32') {
      throw new Error(
        'USB printing only works on Windows. Use printerType=network on other platforms.',
      );
    }

    const s = this.settings.get();
    const printerName = s.printerName?.trim();
    if (!printerName) {
      throw new Error(
        'USB printer name not set. Go to Admin > Settings > Printer and enter the ' +
        'Windows shared-printer UNC path (e.g. \\\\localhost\\EpsonReceipt) or port (COM1 / LPT1).',
      );
    }
    // Guard against a plain name (no backslash, not a port) which would make
    // "copy /b" silently create a file and report success without printing anything.
    const isUncPath = printerName.startsWith('\\\\');
    const isPort = /^(COM|LPT)\d+$/i.test(printerName);
    if (!isUncPath && !isPort) {
      throw new Error(
        `USB printer name "${printerName}" looks like a plain filename. ` +
        'Use a UNC path (\\\\server\\share) or a port (COM1 / LPT1) to avoid creating a stray file.',
      );
    }

    // Write raw ESC/POS bytes to a temp file, then copy /b to the Windows printer.
    // The printer must have "Generic / Text Only" driver installed in Windows.
    const tmpFile = path.join(
      os.tmpdir(),
      `esc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.prn`,
    );

    await fs.promises.writeFile(tmpFile, data);
    try {
      // Double-quote both paths; redirect stdout/stderr to nul so cmd doesn't hang
      await execAsync(`cmd /c "copy /b "${tmpFile}" "${printerName}" > nul 2>&1"`, {
        timeout: 10_000,
      });
    } finally {
      fs.promises.unlink(tmpFile).catch(() => { /* ignore cleanup errors */ });
    }
  }

  // ─── Preview (returns base64 of ESC/POS bytes, for screen display) ────────

  previewToScreen(bytes: Buffer): string {
    return bytes.toString('base64');
  }

  // ─── List jobs ────────────────────────────────────────────────────────────

  listJobs(limit = 50): PrintJob[] {
    return (
      this.db.raw
        .prepare<[number], PrintJobRow>(`SELECT * FROM print_jobs ORDER BY created_at DESC LIMIT ?`)
        .all(limit) as PrintJobRow[]
    ).map(this.mapJob);
  }

  getJob(id: string): PrintJob {
    return this.mapJob(
      this.db.raw.prepare<[string], PrintJobRow>('SELECT * FROM print_jobs WHERE id=?').get(id) as PrintJobRow,
    );
  }

  async retryJob(jobId: string): Promise<PrintJob> {
    this.db.raw.prepare(`UPDATE print_jobs SET status='queued' WHERE id=?`).run(jobId);
    const job = this.db.raw.prepare<[string], PrintJobRow>('SELECT * FROM print_jobs WHERE id=?').get(jobId) as PrintJobRow;
    const payloadObj = JSON.parse(job.payload) as { _bytes?: string };
    const bytes = payloadObj._bytes ? Buffer.from(payloadObj._bytes, 'base64') : Buffer.alloc(0);
    await this.attemptPrint(jobId, bytes);
    return this.getJob(jobId);
  }

  async testPrint(): Promise<{ jobId: string; bytes: string }> {
    const { EscPosBuilder } = await import('./escpos');
    const s = this.settings.get();
    const b = new EscPosBuilder(s.printerWidth);
    b.bigCenter('TEST PRINT').lf()
      .center(s.restaurantName).lf()
      .center(new Date().toLocaleString('en-IN', { timeZone: s.timezone })).lf()
      .divider()
      .center('Printer is working correctly').lf()
      .divider()
      .cut();

    const bytes = b.get();
    const job = await this.queueJob('test', 'test', { text: 'test' }, bytes);
    return { jobId: job.id, bytes: bytes.toString('base64') };
  }

  private mapJob(row: PrintJobRow): PrintJob {
    return {
      id: row.id,
      type: row.type as PrintJob['type'],
      referenceId: row.reference_id,
      status: row.status as PrintJob['status'],
      payload: row.payload,
      attempts: row.attempts,
      lastError: row.last_error,
      createdAt: row.created_at,
      completedAt: row.completed_at,
    };
  }
}
