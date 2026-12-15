import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  charsPerLine, dotsAcross, validatePrinterSetup,
  type PrinterSlot, type PrintJob, type PrintHealth, type PrintProblem,
} from '@restrobill/shared';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import { SettingsService } from '../settings/settings.service';
import { PrinterSetupService } from './printer-setup.service';
import { buildLines, type PrintDoc, type ShopInfo } from './ticket';
import { linesToEscPos } from './escpos';
import { linesToRaster } from './raster';
import {
  sendBytes, PrintError, listWindowsPrinters, listComPorts, findNetworkPrinters,
  type WindowsPrinterInfo, type ComPortInfo, type FoundPrinter,
} from './transport';

interface PrintJobRow {
  id: string; type: string; reference_id: string; status: string;
  payload: string; attempts: number; last_error: string | null;
  created_at: string; completed_at: string | null; device_id: string;
  slot: string | null; label: string | null; browser: number; claimed_at: string | null;
}

interface JobPayload {
  doc?: PrintDoc;
  /** the screen may print this by itself (no click) */
  auto?: boolean;
  /** paper layout of the browser print page */
  paper?: BrowserPaper;
  /** very old jobs (before printer setup existed) carry finished bytes */
  _bytes?: string;
}

export type BrowserPaper = '58' | '80' | 'a4';

@Injectable()
export class PrintingService {
  private readonly logger = new Logger(PrintingService.name);
  private retryInterval: ReturnType<typeof setInterval> | null = null;
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly settings: SettingsService,
    private readonly setup: PrinterSetupService,
  ) {}

  onModuleInit(): void {
    // A ticket is never dropped: failed jobs are tried again and again (PRINT_RETRY_MS, default 30 s)
    const every = parseInt(process.env.PRINT_RETRY_MS ?? '30000', 10) || 30_000;
    this.retryInterval = setInterval(() => void this.processQueue(), every);
    setTimeout(() => void this.processQueue(), 2000);
  }

  onModuleDestroy(): void {
    if (this.retryInterval) clearInterval(this.retryInterval);
  }

  shop(): ShopInfo {
    const s = this.settings.get();
    return { restaurantName: s.restaurantName, address: s.address, phone: s.phone, gstin: s.gstin, upiId: s.upiId, timezone: s.timezone };
  }

  // ─── Queue a document ─────────────────────────────────────────────────────

  /**
   * Save the ticket first (so it can never be lost), then try to print it.
   * `slotKey` is 'kitchen', 'bill' or 'station:<id>'.
   */
  async queueDoc(slotKey: string, type: 'kot' | 'bill' | 'test', referenceId: string, doc: PrintDoc): Promise<PrintJob> {
    const r = this.setup.resolve(slotKey);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const browser = r.slot.connection === 'browser' ? 1 : 0;
    const payload: JobPayload = { doc, auto: browser === 1 && r.slot.autoBrowserPrint, paper: r.slot.paper };

    this.db.raw
      .prepare(
        `INSERT INTO print_jobs(id,type,reference_id,status,payload,attempts,created_at,device_id,slot,label,browser)
         VALUES(?,?,?,'queued',?,0,?,?,?,?,?)`,
      )
      .run(id, type, referenceId, JSON.stringify(payload), now, this.db.deviceId, r.key, r.label, browser);

    this.events.emit('print_job.queued', {
      printJobId: id, type, referenceId, slot: r.key, browser: browser === 1, autoPrint: !!payload.auto,
    });

    setImmediate(() => void this.attempt(id));
    return this.getJob(id);
  }

  async processQueue(): Promise<void> {
    const jobs = this.db.raw
      .prepare(`SELECT id FROM print_jobs WHERE status IN ('queued','failed') AND browser=0 ORDER BY created_at LIMIT 30`)
      .all() as { id: string }[];
    for (const j of jobs) await this.attempt(j.id);
  }

  // ─── One attempt ──────────────────────────────────────────────────────────

  private async attempt(jobId: string): Promise<void> {
    if (this.inFlight.has(jobId)) return;
    this.inFlight.add(jobId);
    try {
      const job = this.db.raw.prepare('SELECT * FROM print_jobs WHERE id=?').get(jobId) as PrintJobRow | undefined;
      if (!job || job.status === 'done' || job.browser === 1) return;

      const r = this.setup.resolve(job.slot ?? 'kitchen'); // looked up NOW, so a changed printer is used for retries
      if (r.slot.connection === 'browser') {
        // the owner changed this printer to "browser" while the ticket was waiting
        this.db.raw.prepare(`UPDATE print_jobs SET browser=1, status='queued', last_error=NULL, label=? WHERE id=?`).run(r.label, jobId);
        this.events.emit('print_job.queued', { printJobId: jobId, type: job.type, referenceId: job.reference_id, slot: r.key, browser: true, autoPrint: r.slot.autoBrowserPrint });
        return;
      }
      if (r.slot.connection === 'screen') {
        this.finish(job, r.label);
        return;
      }

      this.db.raw.prepare(`UPDATE print_jobs SET status='printing', attempts=attempts+1, label=? WHERE id=?`).run(r.label, jobId);
      try {
        const bytes = this.renderBytes(job, r.slot);
        await sendBytes(r.slot, bytes);
        this.finish(job, r.label);
      } catch (err) {
        const msg = err instanceof PrintError ? err.plain : `The printer could not print (${(err as Error).message}).`;
        this.db.raw.prepare(`UPDATE print_jobs SET status='failed', last_error=? WHERE id=?`).run(msg, jobId);
        this.events.emit('print_job.failed', { printJobId: jobId, error: msg, slot: r.key });
        this.logger.warn(`Print job failed: ${jobId} – ${msg}`);
      }
    } finally {
      this.inFlight.delete(jobId);
    }
  }

  private finish(job: PrintJobRow, label: string): void {
    this.db.raw
      .prepare(`UPDATE print_jobs SET status='done', completed_at=?, last_error=NULL, label=? WHERE id=?`)
      .run(new Date().toISOString(), label, job.id);
    this.events.emit('print_job.done', { printJobId: job.id, type: job.type as 'kot' | 'bill' | 'test', referenceId: job.reference_id });
    this.logger.log(`Print job done: ${job.id}`);
  }

  private renderBytes(job: PrintJobRow, slot: PrinterSlot): Buffer {
    const payload = JSON.parse(job.payload) as JobPayload;
    if (!payload.doc) {
      if (payload._bytes) return Buffer.from(payload._bytes, 'base64');
      throw new PrintError('This old ticket has no content to print.');
    }
    return this.docToBytes(payload.doc, slot);
  }

  /** The ticket as bytes for a thermal printer (normal text, or as a picture). */
  docToBytes(doc: PrintDoc, slot: PrinterSlot): Buffer {
    const paper = slot.paper === 'a4' ? '80' : slot.paper;
    const chars = charsPerLine(paper);
    if (slot.printStyle === 'picture') {
      return linesToRaster(buildLines(doc, chars, false), { dots: dotsAcross(paper), chars }).bytes;
    }
    return linesToEscPos(buildLines(doc, chars, slot.rupeeAsRs), { width: chars, codePage: slot.codePage });
  }

  // ─── Test print (right now, straight to the printer, with a plain answer) ──

  async testSlot(rawSlot: unknown, label: string): Promise<{ ok: boolean; message: string; jobId?: string; mode: 'printer' | 'browser' | 'screen' }> {
    const v = validatePrinterSetup({ sameForBoth: false, kitchen: rawSlot, bill: { connection: 'browser' } });
    if (!v.ok) return { ok: false, mode: 'printer', message: `Not printed, because ${lowerFirst(v.reason)}.` };
    const slot = v.setup.kitchen;
    const doc: PrintDoc = {
      kind: 'test', shop: this.shop(), at: new Date().toISOString(),
      paperLabel: slot.paper === 'a4' ? 'A4' : `${slot.paper} mm`,
    };

    if (slot.connection === 'screen') {
      return { ok: true, mode: 'screen', message: 'Nothing to print here: tickets for this printer appear on the Kitchen screen (open /kitchen).' };
    }
    if (slot.connection === 'browser') {
      // a test page that the screen prints in the browser
      const id = crypto.randomUUID();
      const payload: JobPayload = { doc, auto: false, paper: slot.paper };
      this.db.raw
        .prepare(
          `INSERT INTO print_jobs(id,type,reference_id,status,payload,attempts,created_at,device_id,slot,label,browser)
           VALUES(?,'test',?,'queued',?,0,?,?,?,?,1)`,
        )
        .run(id, 'test', JSON.stringify(payload), new Date().toISOString(), this.db.deviceId, 'test', label);
      return { ok: true, mode: 'browser', jobId: id, message: 'A test page is ready. A print window opens on this screen — choose your printer there.' };
    }
    try {
      await sendBytes(slot, this.docToBytes(doc, slot));
      return { ok: true, mode: 'printer', message: 'Printed. Look at the paper: the line check, the rupee lines and the cut.' };
    } catch (err) {
      const plain = err instanceof PrintError ? err.plain : (err as Error).message;
      return { ok: false, mode: 'printer', message: `Not printed, because ${lowerFirst(plain)}` };
    }
  }

  // ─── Browser printing ─────────────────────────────────────────────────────

  /** Jobs waiting for a screen to print them in the browser. */
  waitingBrowserJobs(): { id: string; type: string; auto: boolean; slot: string | null; label: string | null; createdAt: string }[] {
    const rows = this.db.raw
      .prepare(`SELECT * FROM print_jobs WHERE browser=1 AND status='queued' ORDER BY created_at LIMIT 50`)
      .all() as PrintJobRow[];
    return rows.map((r) => ({
      id: r.id, type: r.type, auto: !!(JSON.parse(r.payload) as JobPayload).auto, slot: r.slot, label: r.label, createdAt: r.created_at,
    }));
  }

  /** Only one open screen may print a given job by itself. */
  claimBrowserJob(jobId: string): boolean {
    const cutoff = new Date(Date.now() - 2 * 60_000).toISOString();
    const r = this.db.raw
      .prepare(`UPDATE print_jobs SET claimed_at=? WHERE id=? AND browser=1 AND status='queued' AND (claimed_at IS NULL OR claimed_at < ?)`)
      .run(new Date().toISOString(), jobId, cutoff);
    return r.changes === 1;
  }

  markBrowserPrinted(jobId: string): PrintJob {
    const job = this.db.raw.prepare('SELECT * FROM print_jobs WHERE id=?').get(jobId) as PrintJobRow | undefined;
    if (!job) throw new NotFoundException('Print job not found');
    this.finish(job, job.label ?? 'Browser');
    return this.getJob(jobId);
  }

  /** "Print this KOT in the browser instead": send a waiting/failed ticket to the browser print page. */
  rerouteToBrowser(jobId: string): PrintJob {
    const job = this.db.raw.prepare('SELECT * FROM print_jobs WHERE id=?').get(jobId) as PrintJobRow | undefined;
    if (!job) throw new NotFoundException('Print job not found');
    const payload = JSON.parse(job.payload) as JobPayload;
    if (!payload.doc) throw new BadRequestException('This old ticket cannot be shown in the browser.');
    payload.auto = false;
    if (!payload.paper) {
      const slot = this.setup.resolve(job.slot ?? 'kitchen').slot;
      payload.paper = slot.paper;
    }
    this.db.raw
      .prepare(`UPDATE print_jobs SET browser=1, status='queued', last_error=NULL, claimed_at=NULL, payload=? WHERE id=?`)
      .run(JSON.stringify(payload), jobId);
    return this.getJob(jobId);
  }

  rerouteSlotToBrowser(slotKey: string): PrintJob[] {
    const rows = this.db.raw
      .prepare(`SELECT id FROM print_jobs WHERE slot=? AND status='failed' AND browser=0 AND type IN ('kot','bill')`)
      .all(slotKey) as { id: string }[];
    return rows.map((r) => this.rerouteToBrowser(r.id));
  }

  /** The ticket as data for the browser print page. */
  getJobDoc(jobId: string): { id: string; type: string; label: string | null; status: string; doc: PrintDoc; paper: BrowserPaper } {
    const job = this.db.raw.prepare('SELECT * FROM print_jobs WHERE id=?').get(jobId) as PrintJobRow | undefined;
    if (!job) throw new NotFoundException('Print job not found');
    const payload = JSON.parse(job.payload) as JobPayload;
    if (!payload.doc) throw new BadRequestException('This old ticket has no page to show.');
    const r = this.setup.resolve(job.slot ?? 'kitchen');
    const paper: BrowserPaper = payload.paper ?? (r.slot.connection === 'browser' ? r.slot.paper : '80');
    return { id: job.id, type: job.type, label: job.label, status: job.status, doc: payload.doc, paper };
  }

  // ─── Health (red banner on the POS screen) ───────────────────────────────

  getHealth(): PrintHealth {
    const rows = this.db.raw
      .prepare(
        `SELECT slot, COUNT(*) n, MIN(created_at) oldest FROM print_jobs
         WHERE status='failed' AND browser=0 AND type IN ('kot','bill') GROUP BY slot`,
      )
      .all() as { slot: string | null; n: number; oldest: string }[];
    const problems: PrintProblem[] = rows.map((r) => {
      const key = r.slot ?? 'kitchen';
      const last = this.db.raw
        .prepare(`SELECT last_error FROM print_jobs WHERE slot IS ? AND status='failed' AND browser=0 ORDER BY created_at DESC LIMIT 1`)
        .get(r.slot) as { last_error: string | null } | undefined;
      return { slot: key, label: this.setup.resolve(key).label, failedCount: r.n, lastError: last?.last_error ?? null, oldestAt: r.oldest };
    });
    const waiting = (this.db.raw.prepare(`SELECT COUNT(*) n FROM print_jobs WHERE browser=1 AND status='queued' AND type IN ('kot','bill')`).get() as { n: number }).n;
    return { problems, browserWaiting: waiting };
  }

  // ─── Lists / jobs ─────────────────────────────────────────────────────────

  listJobs(limit = 50): PrintJob[] {
    return (this.db.raw.prepare(`SELECT * FROM print_jobs ORDER BY created_at DESC LIMIT ?`).all(limit) as PrintJobRow[]).map(this.mapJob);
  }

  getJob(id: string): PrintJob {
    const row = this.db.raw.prepare('SELECT * FROM print_jobs WHERE id=?').get(id) as PrintJobRow | undefined;
    if (!row) throw new NotFoundException('Print job not found');
    return this.mapJob(row);
  }

  async retryJob(jobId: string): Promise<PrintJob> {
    this.getJob(jobId);
    this.db.raw.prepare(`UPDATE print_jobs SET status='queued' WHERE id=? AND status<>'done'`).run(jobId);
    await this.attempt(jobId);
    return this.getJob(jobId);
  }

  /** Old "Test Print" button of the Print Queue screen: queue a test page for the kitchen printer. */
  async testPrint(): Promise<PrintJob> {
    return this.queueDoc('kitchen', 'test', 'test', { kind: 'test', shop: this.shop(), at: new Date().toISOString(), paperLabel: 'Kitchen printer' });
  }

  // ─── Setup screen helpers ─────────────────────────────────────────────────

  windowsPrinters(): Promise<{ supported: boolean; printers: WindowsPrinterInfo[]; message: string }> { return listWindowsPrinters(); }
  comPorts(): Promise<{ ports: ComPortInfo[]; message: string }> { return listComPorts(); }
  scan(): Promise<{ found: FoundPrinter[]; scanned: number }> { return findNetworkPrinters(9100); }

  private mapJob(row: PrintJobRow): PrintJob {
    return {
      id: row.id,
      type: row.type as PrintJob['type'],
      referenceId: row.reference_id,
      status: row.status as PrintJob['status'],
      payload: '',            // the ticket data is internal; screens use /api/print/jobs/:id/doc
      attempts: row.attempts,
      lastError: row.last_error,
      createdAt: row.created_at,
      completedAt: row.completed_at,
      slot: row.slot,
      label: row.label,
      waitingForBrowser: row.browser === 1 && row.status === 'queued',
    };
  }
}

function lowerFirst(s: string): string {
  return s ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}
