import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import * as path from 'path';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import { BillingService } from '../billing/billing.service';
import { SettingsService } from '../settings/settings.service';
import type { MessagingProvider } from './messaging-provider.interface';
import { BaileysProvider } from './baileys.provider';
import { isCloud } from '../../cloud/role';
import type { DomainEvent } from '@restrobill/shared';
import type { BillFinalizedPayload } from '@restrobill/shared';

interface WaRow {
  id: string; bill_id: string; mobile: string; type: string;
  status: string; attempts: number; last_error: string | null;
  created_at: string; sent_at: string | null; device_id: string;
}

@Injectable()
export class WhatsappService implements OnModuleInit {
  private readonly logger = new Logger(WhatsappService.name);
  private provider: MessagingProvider | null = null;
  private retryInterval: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly billing: BillingService,
    private readonly settings: SettingsService,
  ) {}

  async onModuleInit(): Promise<void> {
    // On the cloud there is no WhatsApp session: it lives on the billing PC and
    // its session files never leave it (docs/CLOUD_PRIMARY.md section 8). A
    // session kept in a container that is replaced at any moment would be lost
    // each time, and two live sessions for one number would fight. Messages
    // stay queued until the PC's agent sends them (stage C).
    if (isCloud()) {
      this.logger.log('Cloud mode: WhatsApp is not started here; messages stay queued for the billing PC.');
    } else {
      // Initialize Baileys provider (non-blocking – restaurant must work without WA)
      const dataDir = process.env.DATA_DIR ?? path.join(process.cwd(), 'data');
      const baileys = new BaileysProvider(dataDir);
      this.provider = baileys;

      baileys.initialize().catch((err: Error) => {
        this.logger.warn(`WhatsApp init failed (non-fatal): ${err.message}`);
      });
    }

    // Listen to bill finalized events
    this.events.on<BillFinalizedPayload>('bill.finalized', (e) => this.onBillFinalized(e));

    // Retry queued messages every minute
    this.retryInterval = setInterval(() => this.processQueue(), 60_000);
  }

  onModuleDestroy(): void {
    if (this.retryInterval) clearInterval(this.retryInterval);
    this.provider?.disconnect().catch(() => {});
  }

  get isConnected(): boolean { return this.provider?.isConnected ?? false; }

  /** For the agent: send one message the cloud made, now, from this PC's WhatsApp. Throws if WhatsApp is not connected. */
  async sendDirect(mobile: string, text: string): Promise<void> {
    if (!this.provider || !this.provider.isConnected) {
      throw new Error('WhatsApp is not connected on this PC. Scan the QR code in Admin, WhatsApp.');
    }
    await this.provider.sendText(mobile, text);
  }

  async getQrDataUrl(): Promise<string | null> {
    return this.provider?.getQrDataUrl() ?? null;
  }

  async disconnect(): Promise<void> {
    await this.provider?.disconnect();
    this.logger.log('WhatsApp disconnected by admin request');
  }

  // ─── Queue a message ──────────────────────────────────────────────────────

  queueMessage(billId: string, mobile: string, type: 'bill' | 'receipt'): void {
    // Check if already queued/sent for this bill+type
    const existing = this.db.raw
      .prepare<[string, string], { status: string }>(
        "SELECT status FROM whatsapp_queue WHERE bill_id=? AND type=? AND status IN ('queued','sent')",
      )
      .get(billId, type) as { status: string } | undefined;
    if (existing) return; // idempotent

    const id = crypto.randomUUID();
    this.db.raw
      .prepare(
        `INSERT INTO whatsapp_queue(id,bill_id,mobile,type,status,attempts,created_at,device_id,agent_state)
         VALUES(?,?,?,?,'queued',0,?,?,?)`,
      )
      // On the cloud the message waits for the agent on the shop PC, which holds the WhatsApp session.
      .run(id, billId, mobile, type, new Date().toISOString(), this.db.deviceId, isCloud() ? 'waiting' : '');

    setImmediate(() => this.processQueue());
  }

  /** Queue a free-text WhatsApp message (e.g. shift change) without a bill. Idempotent by mobile+message. */
  queueText(mobile: string, message: string): void {
    const existing = this.db.raw
      .prepare<[string, string], { status: string }>(
        "SELECT status FROM whatsapp_queue WHERE bill_id IS NULL AND mobile=? AND message=? AND status IN ('queued','sent')",
      )
      .get(mobile, message) as { status: string } | undefined;
    if (existing) return;

    const id = crypto.randomUUID();
    this.db.raw
      .prepare(
        `INSERT INTO whatsapp_queue(id,bill_id,mobile,type,message,status,attempts,created_at,device_id,agent_state)
         VALUES(?,NULL,?,'bill',?,'queued',0,?,?,?)`,
      )
      .run(id, mobile, message, new Date().toISOString(), this.db.deviceId, isCloud() ? 'waiting' : '');

    setImmediate(() => this.processQueue());
  }

  private onBillFinalized(event: DomainEvent<BillFinalizedPayload>): void {
    const { billId } = event.payload;
    try {
      const bill = this.billing.getBill(billId);
      if (bill.customerMobile) {
        this.queueMessage(billId, bill.customerMobile, 'bill');
      }
    } catch { /* ok if bill not found */ }
  }

  async processQueue(): Promise<void> {
    if (!this.isConnected) return; // skip if offline – will retry when connected

    const rows = this.db.raw
      .prepare<[], WaRow>(
        `SELECT * FROM whatsapp_queue WHERE status='queued' AND attempts < 5
         ORDER BY created_at LIMIT 10`,
      )
      .all() as WaRow[];

    for (const row of rows) {
      await this.trySend(row);
    }
  }

  private async trySend(row: WaRow): Promise<void> {
    // Increment attempts optimistically
    this.db.raw
      .prepare(`UPDATE whatsapp_queue SET attempts=attempts+1 WHERE id=?`)
      .run(row.id);

    try {
      const text = this.buildMessageText(row.bill_id, row.type as 'bill' | 'receipt');
      await this.provider!.sendText(row.mobile, text);

      this.db.raw
        .prepare(`UPDATE whatsapp_queue SET status='sent', sent_at=?, last_error=NULL WHERE id=?`)
        .run(new Date().toISOString(), row.id);

      this.events.emit('whatsapp.sent', { queueItemId: row.id, billId: row.bill_id, mobile: row.mobile, type: row.type as 'bill' | 'receipt' });
      this.logger.log(`WhatsApp sent to ${row.mobile} (${row.type})`);
    } catch (err) {
      const msg = (err as Error).message;
      this.db.raw
        .prepare(`UPDATE whatsapp_queue SET status='failed', last_error=? WHERE id=?`)
        .run(msg, row.id);
      this.logger.warn(`WhatsApp send failed: ${msg}`);
    }
  }

  /** The words of the message. The cloud builds it, the shop PC's agent sends it. */
  buildText(billId: string, type: 'bill' | 'receipt'): string {
    return this.buildMessageText(billId, type);
  }

  private buildMessageText(billId: string, type: 'bill' | 'receipt'): string {
    const bill = this.billing.getBill(billId);
    const s = this.settings.get();
    const totalRupees = (bill.grandTotal / 100).toFixed(2);

    if (type === 'bill') {
      const lines = [`*${s.restaurantName}*`, `Bill No: ${bill.billNumber}`, ``];
      for (const item of bill.items) {
        lines.push(`${item.quantity}x ${item.itemName} – Rs.${(item.lineTotal / 100).toFixed(2)}`);
      }
      lines.push(``, `*Total: Rs.${totalRupees}*`);
      if (bill.discountAmount > 0) lines.push(`Discount: -Rs.${(bill.discountAmount / 100).toFixed(2)}`);
      lines.push(``, `Thank you for dining with us! 🙏`);
      return lines.join('\n');
    } else {
      return [
        `*${s.restaurantName}*`,
        `Payment received for ${bill.billNumber}`,
        `Amount: *Rs.${totalRupees}*`,
        `Thank you! 🙏`,
      ].join('\n');
    }
  }

  listQueue(limit = 50): WaRow[] {
    return this.db.raw
      .prepare<[number], WaRow>('SELECT * FROM whatsapp_queue ORDER BY created_at DESC LIMIT ?')
      .all(limit) as WaRow[];
  }
}
