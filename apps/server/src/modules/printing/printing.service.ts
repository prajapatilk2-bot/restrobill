import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  activeUpi, charsPerLine, dotsAcross, validatePrinterSetup,
  type PrinterSlot, type PrintJob, type PrintHealth, type PrintProblem,
} from '@restrobill/shared';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import { SettingsService } from '../settings/settings.service';
import { PrinterSetupService } from './printer-setup.service';
import { isCloud } from '../../cloud/role';
import { buildLines, type PrintDoc, type ShopInfo, type TicketLine } from './ticket';
import { bitmapToEscPos, decodePicture, type Bitmap } from './picture';
import { BrandingService } from '../catalog/branding.service';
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
  agent_state: string; leased_by: string | null; lease_until: string | null;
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
  /** pictures already turned into dots (the logo, mostly) */
  private readonly pictureCache = new Map<string, Bitmap>();

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly settings: SettingsService,
    private readonly setup: PrinterSetupService,
    private readonly branding: BrandingService,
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
    const b = this.branding.all();
    const upi = activeUpi(b.upi);
    return {
      // the business profile is what the owner typed in Admin; Settings is used only where a field was left empty
      restaurantName: b.profile.name || s.restaurantName,
      address: b.profile.address || s.address,
      phone: b.profile.phone || s.phone,
      gstin: b.profile.gstin || s.gstin,
      upiId: upi?.id || s.upiId,
      timezone: s.timezone,
      profile: {
        ...b.profile,
        name: b.profile.name || s.restaurantName,
        address: b.profile.address || s.address,
        phone: b.profile.phone || s.phone,
        gstin: b.profile.gstin || s.gstin,
      },
      billLayout: b.billLayout,
      kotLayout: b.kotLayout,
    };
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
    // On the cloud there is no printer to reach. A ticket for a real printer is handed to the agent on the shop PC
    // (which prints it with ITS Printer Setup). Browser and Kitchen-screen tickets work from the screen as before.
    const agentState = isCloud() && browser === 0 && r.slot.connection !== 'screen' ? 'waiting' : '';

    this.db.raw
      .prepare(
        `INSERT INTO print_jobs(id,type,reference_id,status,payload,attempts,created_at,device_id,slot,label,browser,agent_state)
         VALUES(?,?,?,'queued',?,0,?,?,?,?,?,?)`,
      )
      .run(id, type, referenceId, JSON.stringify(payload), now, this.db.deviceId, r.key, r.label, browser, agentState);

    this.events.emit('print_job.queued', {
      printJobId: id, type, referenceId, slot: r.key, browser: browser === 1, autoPrint: !!payload.auto,
    });

    if (agentState === '') setImmediate(() => void this.attempt(id));
    return this.getJob(id);
  }

  async processQueue(): Promise<void> {
    const jobs = this.db.raw
      .prepare(`SELECT id FROM print_jobs WHERE status IN ('queued','failed') AND browser=0 AND agent_state='' ORDER BY created_at LIMIT 30`)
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
      if (job.agent_state !== '') return; // the agent on the shop PC owns this ticket: never printed from here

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
        const bytes = await this.renderBytes(job, r.slot);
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

  private async renderBytes(job: PrintJobRow, slot: PrinterSlot): Promise<Buffer> {
    const payload = JSON.parse(job.payload) as JobPayload;
    if (!payload.doc) {
      if (payload._bytes) return Buffer.from(payload._bytes, 'base64');
      throw new PrintError('This old ticket has no content to print.');
    }
    return this.docToBytes(payload.doc, slot);
  }

  /**
   * The ticket as bytes for a thermal printer (normal text, or the whole ticket as a picture).
   * Pictures inside the ticket — the shop's logo, a UPI QR — are turned into dots here. A picture that can not be read
   * is left out and the rest of the ticket still prints: paper with no logo is better than no bill at all.
   */
  async docToBytes(doc: PrintDoc, slot: PrinterSlot): Promise<Buffer> {
    const paper = slot.paper === 'a4' ? '80' : slot.paper;
    const chars = charsPerLine(paper);
    const asPicture = slot.printStyle === 'picture';
    const lines = buildLines(doc, chars, asPicture ? false : slot.rupeeAsRs);
    const maps = await this.decodePictures(lines, dotsAcross(paper));
    if (asPicture) {
      return linesToRaster(lines, { dots: dotsAcross(paper), chars, pictures: maps.bitmaps }).bytes;
    }
    return linesToEscPos(lines, { width: chars, codePage: slot.codePage, pictures: maps.bytes });
  }

  /** Every picture in the ticket, as dots. Remembered by picture + width, because a logo hardly ever changes. */
  private async decodePictures(lines: TicketLine[], dots: number): Promise<{ bitmaps: Map<string, Bitmap>; bytes: Map<string, Buffer> }> {
    const bitmaps = new Map<string, Bitmap>();
    const bytes = new Map<string, Buffer>();
    for (const l of lines) {
      if (l.t !== 'image' || bitmaps.has(l.png)) continue;
      const want = Math.min(l.dots, dots);
      const key = `${want}:${l.png.length}:${l.png.slice(-40)}`;
      let bm = this.pictureCache.get(key);
      if (!bm) {
        try {
          bm = (await decodePicture(l.png, want)) ?? undefined;
        } catch (err) {
          this.logger.warn(`A picture could not be printed (${(err as Error).message}); the ticket prints without it.`);
        }
        if (bm) {
          if (this.pictureCache.size > 8) this.pictureCache.clear();
          this.pictureCache.set(key, bm);
        }
      }
      if (bm) {
        bitmaps.set(l.png, bm);
        bytes.set(l.png, bitmapToEscPos(bm, l.align ?? 'center'));
      }
    }
    return { bitmaps, bytes };
  }

  // ─── For the print agent: a ticket that the cloud made ────────────────────

  /**
   * Gets a cloud ticket ready for THIS PC's printer. Nothing is sent yet; if this throws, nothing was printed.
   * The printer is looked up in THIS PC's Printer Setup (the cloud cannot see the shop's printers).
   */
  async prepareForAgent(slotKey: string | null, doc: unknown): Promise<{ slot: PrinterSlot; label: string; bytes: Buffer }> {
    const r = this.setup.resolve(slotKey ?? 'kitchen');
    if (r.slot.connection === 'browser' || r.slot.connection === 'screen') {
      throw new PrintError(
        `The ${r.label} on this PC prints from a screen, not from the PC itself, so the cloud's ticket cannot be printed here. Change it in Printer Setup on this PC.`,
        false,
      );
    }
    if (!doc || typeof doc !== 'object') throw new PrintError('This ticket has no content to print.', false);
    return { slot: r.slot, label: r.label, bytes: await this.docToBytes(doc as PrintDoc, r.slot) };
  }

  /** Sends the prepared bytes. Throws PrintError; `maybeSent` says whether anything could have reached the printer. */
  sendPrepared(slot: PrinterSlot, bytes: Buffer): Promise<void> {
    return sendBytes(slot, bytes);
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
    if (isCloud() && slot.connection !== 'browser') {
      return {
        ok: false, mode: 'printer',
        message: 'The cloud cannot reach a printer in the shop. Test this printer on the shop PC (open Admin there, then Printer Setup). The shop PC prints the cloud\'s tickets with its own Printer Setup.',
      };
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
      await sendBytes(slot, await this.docToBytes(doc, slot));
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
    if (isCloud()) {
      const cutoff = new Date(Date.now() - 90_000).toISOString();
      const stuck = this.db.raw
        .prepare(
          `SELECT COUNT(*) n, MIN(created_at) oldest FROM print_jobs
            WHERE agent_state IN ('waiting','leased') AND status='queued' AND browser=0 AND type IN ('kot','bill') AND created_at < ?`,
        )
        .get(cutoff) as { n: number; oldest: string | null };
      if (stuck.n > 0) {
        problems.push({
          slot: 'agent', label: 'Shop PC (print agent)', failedCount: stuck.n, oldestAt: stuck.oldest ?? cutoff,
          lastError: `${stuck.n} ticket(s) are waiting for the shop PC. Is the shop PC switched on and connected to the internet?`,
        });
      }
    }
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
    const row = this.db.raw.prepare('SELECT agent_state FROM print_jobs WHERE id=?').get(jobId) as { agent_state: string };
    if (row.agent_state !== '') {
      // A ticket handled by the shop PC's agent. A person may send it again only when it is NOT in the agent's hands -
      // otherwise the same ticket could come out twice.
      if (row.agent_state === 'leased' || row.agent_state === 'printing') {
        throw new BadRequestException('The shop PC is printing this ticket right now. Wait a moment, then look at the printer.');
      }
      this.db.raw
        .prepare(
          `UPDATE print_jobs SET agent_state='waiting', status='queued', last_error=NULL, leased_by=NULL, lease_until=NULL
            WHERE id=? AND status<>'done'`,
        )
        .run(jobId);
      return this.getJob(jobId);
    }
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
