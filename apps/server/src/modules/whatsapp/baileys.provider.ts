/**
 * BaileysProvider – wraps Baileys 7.2.1 (ESM-only) via dynamic import.
 * NOT TESTED ON REAL DEVICE – session storage is a local directory.
 *
 * Session files are stored in DATA_DIR/whatsapp-auth/ and must NEVER be committed.
 */
import { Logger } from '@nestjs/common';
import * as path from 'path';
import * as fs from 'fs';
import * as QRCode from 'qrcode';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pino = require('pino') as (opts: { level: string }) => unknown;
import type { MessagingProvider } from './messaging-provider.interface';

export class BaileysProvider implements MessagingProvider {
  readonly name = 'baileys';
  private readonly logger = new Logger(BaileysProvider.name);
  private sock: unknown = null;
  private _isConnected = false;
  private _qrDataUrl: string | null = null;
  private readonly authDir: string;

  constructor(dataDir: string) {
    this.authDir = path.join(dataDir, 'whatsapp-auth');
    fs.mkdirSync(this.authDir, { recursive: true });
  }

  get isConnected(): boolean { return this._isConnected; }

  async initialize(): Promise<void> {
    // Dynamic import: Baileys is ESM-only, server is CJS
    const baileys = await import('baileys') as unknown as {
      default: Function;
      useMultiFileAuthState: Function;
      DisconnectReason: { loggedOut: number };
      fetchLatestBaileysVersion: Function;
    };
    const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = baileys;

    const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
    const { version } = await fetchLatestBaileysVersion();

    const socket = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      // Baileys calls logger.child(...), so it needs a real pino logger (a plain object crashes it).
      logger: pino({ level: 'silent' }),
    }) as {
      ev: { on: Function; process: Function };
      sendMessage: Function;
      logout: Function;
      ws: { close: Function };
    };

    this.sock = socket;

    socket.ev.on('creds.update', saveCreds);

    socket.ev.on('connection.update', async (update: {
      connection?: string;
      lastDisconnect?: { error?: { output?: { statusCode?: number } } };
      qr?: string;
    }) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        this._qrDataUrl = await QRCode.toDataURL(qr, { width: 300, margin: 2 });
        this.logger.log('WhatsApp QR generated – scan in admin panel');
      }

      if (connection === 'open') {
        this._isConnected = true;
        this._qrDataUrl = null;
        this.logger.log('WhatsApp connected ✓');
      }

      if (connection === 'close') {
        this._isConnected = false;
        const code = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output?.statusCode;
        const shouldReconnect = code !== DisconnectReason.loggedOut;
        this.logger.warn(`WhatsApp disconnected (code=${code}, reconnect=${shouldReconnect})`);
        if (shouldReconnect) {
          setTimeout(() => this.initialize().catch(() => {}), 5000);
        }
      }
    });
  }

  async getQrDataUrl(): Promise<string | null> {
    return this._qrDataUrl;
  }

  async sendText(mobile: string, text: string): Promise<void> {
    if (!this._isConnected || !this.sock) {
      throw new Error('WhatsApp not connected');
    }
    // Normalize to JID: 919876543210@s.whatsapp.net
    const jid = mobile.replace(/[^0-9]/g, '').replace(/^0/, '91') + '@s.whatsapp.net';
    const sock = this.sock as { sendMessage: Function };
    await sock.sendMessage(jid, { text });
  }

  async disconnect(): Promise<void> {
    this._isConnected = false;
    const sock = this.sock as { ws?: { close: Function } } | null;
    try { sock?.ws?.close(); } catch { /* ok */ }
    this.sock = null;
  }
}
