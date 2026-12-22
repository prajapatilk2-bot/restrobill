import { BadRequestException, ConflictException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { SettingsService } from '../modules/settings/settings.service';
import { BackupService } from '../modules/system/backup.service';
import { applyDoc, deleteDoc, resetColumnCache } from '../cloud/apply-doc';
import { OWNED_TABLES } from '../cloud/rebuild.service';
import { openPinHash, unusablePinHash, PinVaultError } from '../cloud/pin-vault';
import { isCloud } from '../cloud/role';
import { DOC_BUILDERS } from '../modules/sync/sync-entities';
import * as os from 'os';

interface FeedChange { type: string; id: string; seq: number; deleted: boolean; changedAt: string; doc: Record<string, unknown> | null }
interface FeedPins { version: number; items: { userId: string; sealed: string; pinChangedAt: string | null }[] }
interface Feed { changes: FeedChange[]; lastSeq: number; hasMore: boolean; headSeq: number; pins: FeedPins | null }

/**
 * Columns of the settings row that describe THIS PC's own printer (the old Settings fields). The cloud has no printer, so
 * its values for these are meaningless here and must never overwrite this PC's. (Printer Setup lives in its own table,
 * which is never copied.)
 */
const PC_OWN_SETTINGS = ['printer_type', 'printer_host', 'printer_port', 'printer_width', 'printer_name'];

/** Tables the first full copy empties on this PC. Printer Setup, print jobs and this PC's own settings are NOT among them. */
const REPLACED_ON_PAIRING = OWNED_TABLES.filter((t) => !['print_jobs', 'printer_setup', 'whatsapp_queue'].includes(t));

export interface StandbyStatus {
  role: 'local' | 'cloud';
  paired: boolean;
  cloudUrl: string | null;
  label: string | null;
  pairedAt: string | null;
  paused: boolean;
  lastOkAt: string | null;
  lastError: string | null;
  /** how many changes the cloud has that this PC has not copied yet (null = unknown) */
  behind: number | null;
  catchingUp: boolean;
  pinsLoaded: boolean;
  /** changes made on this PC that the cloud has not confirmed yet */
  pendingUpload: number;
  /** since when this PC has not been able to reach the cloud (null = it can) */
  downSince: string | null;
}

/**
 * The standby copy on the shop PC.
 *
 * The PC asks the cloud "what changed since change number N?" over an OUTGOING https call (nothing to set up on the shop
 * router) and applies it to its own database: menu, tables, staff, settings, open orders, bills. Staff PINs arrive sealed
 * with PIN_PEPPER and are opened with the same secret, typed once on this PC, so staff can log in here with no internet.
 *
 * This is a COPY. Normal days run on the cloud. If someone uses this PC on its own, "pause copying" keeps the cloud from
 * overwriting what they just did (stage D will switch and merge by itself).
 */
@Injectable()
export class StandbyService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Standby');
  private timer: NodeJS.Timeout | null = null;
  private pulling = false;
  private failures = 0;
  private stopped = false;
  private catchingUp = false;

  constructor(
    private readonly db: DatabaseService,
    private readonly settings: SettingsService,
    private readonly backups: BackupService,
  ) {}

  // ─── small config store (device_config, never copied anywhere) ─────────────

  private cfg(key: string): string | null {
    const r = this.db.raw.prepare('SELECT value FROM device_config WHERE key=?').get(`standby_${key}`) as { value: string } | undefined;
    return r ? r.value : null;
  }
  private setCfg(key: string, value: string): void {
    this.db.raw
      .prepare('INSERT INTO device_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(`standby_${key}`, value);
  }
  private delCfg(...keys: string[]): void {
    for (const k of keys) this.db.raw.prepare('DELETE FROM device_config WHERE key=?').run(`standby_${k}`);
  }

  isPaired(): boolean { return !isCloud() && !!this.cfg('token'); }
  isPaused(): boolean { return this.cfg('paused') === '1'; }

  /** Used by the agent: where to talk to and as whom. */
  link(): { url: string; token: string } | null {
    const url = this.cfg('url'); const token = this.cfg('token');
    return this.isPaired() && url && token ? { url, token } : null;
  }

  // ─── start / stop ──────────────────────────────────────────────────────────

  onModuleInit(): void {
    if (isCloud()) return;
    this.schedule(3000);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), ms);
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    let next = parseInt(process.env.STANDBY_POLL_MS ?? '10000', 10) || 10_000;
    try {
      if (this.isPaired() && !this.isPaused()) {
        // Hand back what was done here FIRST. Copying first could overwrite a change made on this PC before the cloud
        // has seen it, and it would be lost without anyone noticing.
        await this.uploadPending();
        await this.pullOnce();
        this.cloudBack();
        await this.helloIfDue();
        this.failures = 0;
      }
    } catch (e) {
      this.failures += 1;
      if (this.isPaired() && !this.cfg('down_since')) this.setCfg('down_since', new Date().toISOString());
      // keep asking often enough that the return to the cloud is noticed quickly
      next = Math.min(parseInt(process.env.STANDBY_MAX_BACKOFF_MS ?? '15000', 10) || 15_000, next * 2 ** Math.min(this.failures, 3));
    }
    this.schedule(next);
  }

  // ─── status ────────────────────────────────────────────────────────────────

  status(): StandbyStatus {
    const after = parseInt(this.cfg('after') ?? '0', 10) || 0;
    const head = this.cfg('head');
    return {
      role: isCloud() ? 'cloud' : 'local',
      paired: this.isPaired(),
      cloudUrl: this.cfg('url'),
      label: this.cfg('label'),
      pairedAt: this.cfg('paired_at'),
      paused: this.isPaused(),
      lastOkAt: this.cfg('last_ok'),
      lastError: this.cfg('last_error'),
      behind: head === null ? null : Math.max(0, parseInt(head, 10) - after),
      catchingUp: this.catchingUp,
      pinsLoaded: this.cfg('pins_version') !== null,
      pendingUpload: this.pendingUploadCount(),
      downSince: this.cfg('down_since'),
    };
  }

  // ─── pairing ───────────────────────────────────────────────────────────────

  async pair(input: { cloudUrl: string; code: string; pepper: string; label?: string; confirmReplace?: boolean }): Promise<StandbyStatus> {
    if (isCloud()) throw new BadRequestException('This is the cloud itself. Pair the shop PC from the shop PC.');
    if (this.isPaired()) throw new ConflictException('This PC is already paired. Remove the pairing first if you want to pair it again.');
    const url = normaliseUrl(input.cloudUrl);
    const pepper = String(input.pepper ?? '').trim();
    if (pepper.length < 16) throw new BadRequestException('The secret (PIN_PEPPER) is at least 16 characters. Type the same one you gave the cloud.');

    const oldSync = this.db.raw.prepare("SELECT 1 FROM device_config WHERE key='cloud_device_token'").get();
    if (oldSync) {
      throw new ConflictException('This PC is linked to the older owner-report cloud. Unlink it first (Admin, Cloud Sync), then pair it as the standby copy.');
    }

    const hasData = this.localDataCount() > 0;
    if (hasData && input.confirmReplace !== true) {
      throw new ConflictException(
        'This PC already has its own menu, tables or bills. Pairing replaces them with the cloud\'s copy (a backup is made first). Tick the box to confirm.',
      );
    }

    // 1. trade the code for this PC's own token
    const res = await this.fetchJson(`${url}/api/standby/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: input.code, label: input.label || 'Shop PC' }),
    });
    const paired = res as { token: string; deviceRef: string; check: string | null };

    // 2. prove the secret is the right one BEFORE keeping anything (the cloud sends one sealed PIN as a sample)
    if (paired.check) {
      try { openPinHash(paired.check, pepper); } catch {
        throw new BadRequestException(
          'The secret you typed does not match the cloud\'s secret (PIN_PEPPER), so staff PINs could not be read. Nothing was changed. Ask the owner for a NEW pairing code and type the secret again carefully.',
        );
      }
    }

    // 3. a backup, then the cloud's copy replaces this PC's restaurant data
    if (hasData) await this.backups.backupNow('manual');
    this.replaceLocalData();

    this.setCfg('url', url);
    this.setCfg('token', paired.token);
    this.setCfg('device_ref', paired.deviceRef);
    this.setCfg('pepper', pepper);
    this.setCfg('label', input.label || 'Shop PC');
    this.setCfg('paired_at', new Date().toISOString());
    this.setCfg('after', '0');
    this.delCfg('pins_version', 'last_error', 'last_ok', 'head', 'paused', 'down_since');
    // From now on every change made ON this PC is recorded, so what is done here during an emergency can be handed back
    // to the cloud. Changes copied FROM the cloud are marked as such and never sent back.
    this.db.raw.prepare('DELETE FROM sync_outbox').run();
    this.db.raw.prepare('UPDATE sync_flags SET paired=1, core_capture=1, applying_cloud=0 WHERE id=1').run();
    this.logger.log(`Paired with the cloud at ${url}. Copying the restaurant now.`);

    void this.pullOnce().catch(() => undefined); // do not make the owner wait for the first copy
    return this.status();
  }

  unpair(): StandbyStatus {
    const waiting = this.pendingUploadCount();
    if (waiting > 0) this.logger.warn(`Unpairing with ${waiting} change(s) not handed to the cloud yet. They stay on this PC only.`);
    this.db.raw.prepare('UPDATE sync_flags SET paired=0, core_capture=0 WHERE id=1').run();
    this.db.raw.prepare('DELETE FROM sync_outbox').run();
    this.delCfg('down_since', 'url', 'token', 'device_ref', 'pepper', 'label', 'paired_at', 'after', 'pins_version', 'last_error', 'last_ok', 'head', 'paused');
    this.logger.log('Standby pairing removed. This PC keeps the data it has.');
    return this.status();
  }

  setPaused(paused: boolean): StandbyStatus {
    if (!this.isPaired()) throw new BadRequestException('This PC is not paired.');
    this.setCfg('paused', paused ? '1' : '0');
    return this.status();
  }

  // ─── the copy ──────────────────────────────────────────────────────────────

  async pullOnce(): Promise<{ applied: number }> {
    const link = this.link();
    if (!link || this.pulling) return { applied: 0 };
    this.pulling = true;
    let applied = 0;
    try {
      for (let page = 0; page < 200; page++) {
        const after = parseInt(this.cfg('after') ?? '0', 10) || 0;
        const pinsAfter = parseInt(this.cfg('pins_version') ?? '0', 10) || 0;
        const feed = (await this.fetchJson(`${link.url}/api/standby/changes?after=${after}&pinsAfter=${pinsAfter}`, {
          headers: { authorization: `Bearer ${link.token}` },
        })) as Feed;
        this.catchingUp = feed.hasMore;
        this.applyPage(feed);
        applied += feed.changes.length;
        if (!feed.hasMore) break;
      }
      this.setCfg('last_ok', new Date().toISOString());
      this.delCfg('last_error');
      return { applied };
    } catch (e) {
      const msg = (e as Error).message;
      this.setCfg('last_error', msg);
      if (applied === 0) this.logger.warn(`Standby copy failed: ${msg}`);
      throw e;
    } finally {
      this.pulling = false;
      this.catchingUp = false;
    }
  }

  /** One page, in one transaction: either all of it is applied or none of it. */
  private applyPage(feed: Feed): void {
    const raw = this.db.raw;
    resetColumnCache();
    // Rows can arrive before the rows they point at (a bill before its table), so references are checked
    // after the whole copy, not row by row. (This pragma only works outside a transaction.)
    raw.pragma('foreign_keys = OFF');
    let touchedSettings = false;
    try {
      this.db.transaction(() => {
        raw.prepare('UPDATE sync_flags SET applying_cloud=1 WHERE id=1').run();
        try {
          for (const c of feed.changes) {
            if (c.deleted || !c.doc) { deleteDoc(raw, c.type, c.id); continue; }
            this.applyOne(c);
            if (c.type === 'settings') touchedSettings = true;
          }
          if (feed.pins) this.applyPins(feed.pins);
        } finally {
          raw.prepare('UPDATE sync_flags SET applying_cloud=0 WHERE id=1').run();
        }
        this.setCfg('after', String(feed.lastSeq));
        this.setCfg('head', String(feed.headSeq));
        if (feed.pins) this.setCfg('pins_version', String(feed.pins.version));
      });
    } finally {
      raw.pragma('foreign_keys = ON');
    }
    if (touchedSettings) this.settings.invalidate();
  }

  private applyOne(c: FeedChange): void {
    const raw = this.db.raw;
    let doc = { ...(c.doc as Record<string, unknown>) };
    if (c.type === 'settings') {
      for (const k of PC_OWN_SETTINGS) delete doc[k];
    } else if (c.type === 'user') {
      // The staff document carries no PIN. A brand-new person gets a PIN nobody can type until theirs arrives
      // (it comes in the same poll, or the next one); an existing person keeps the PIN this PC already has.
      const exists = raw.prepare('SELECT 1 FROM users WHERE id=?').get(c.id);
      if (!exists) doc = { ...doc, pin_hash: unusablePinHash() };
    }
    applyDoc(raw, c.type, c.id, doc, undefined, 'upsert');
  }

  private applyPins(pins: FeedPins): void {
    const pepper = this.cfg('pepper') ?? '';
    const upd = this.db.raw.prepare('UPDATE users SET pin_hash=?, pin_changed_at=? WHERE id=?');
    for (const p of pins.items) {
      let hash: string;
      try { hash = openPinHash(p.sealed, pepper); } catch (e) {
        if (e instanceof PinVaultError) {
          throw new Error('The staff PINs from the cloud could not be opened. The secret (PIN_PEPPER) on this PC is not the same as on the cloud. Remove the pairing and pair again.');
        }
        throw e;
      }
      upd.run(hash, p.pinChangedAt, p.userId);
    }
  }

  // ─── handing back what was done on this PC ────────────────────────────────

  pendingUploadCount(): number {
    const r = this.db.raw
      .prepare("SELECT COUNT(DISTINCT entity || ':' || entity_id) c FROM sync_outbox WHERE status='pending' AND origin=0")
      .get() as { c: number };
    return r.c;
  }

  /**
   * Sends every change made on this PC to the cloud. Kept until the cloud answers 200 - which it does only after
   * PostgreSQL has them - and only then forgotten. Safe to send twice: the cloud stores the same record once.
   */
  async uploadPending(): Promise<{ sent: number; conflicts: number }> {
    const link = this.link();
    if (!link) return { sent: 0, conflicts: 0 };
    // what was copied FROM the cloud is never sent back
    this.db.raw.prepare("DELETE FROM sync_outbox WHERE origin=1").run();
    let sent = 0; let conflicts = 0;
    for (let page = 0; page < 50; page++) {
      const rows = this.db.raw
        .prepare("SELECT seq, entity, entity_id, op, changed_at FROM sync_outbox WHERE status='pending' AND origin=0 ORDER BY seq LIMIT 500")
        .all() as { seq: number; entity: string; entity_id: string; op: 'upsert' | 'delete'; changed_at: string }[];
      if (rows.length === 0) break;
      const latest = new Map<string, (typeof rows)[number]>();
      for (const r of rows) latest.set(`${r.entity}:${r.entity_id}`, r);
      const docs = [...latest.values()].map((r) => {
        const build = (DOC_BUILDERS as Record<string, ((db: unknown, id: string) => Record<string, unknown> | null) | undefined>)[r.entity];
        const doc = build ? build(this.db.raw, r.entity_id) : null;
        return { type: r.entity, id: r.entity_id, op: (r.op === 'delete' || !doc ? 'delete' : 'upsert') as 'upsert' | 'delete', changedAt: r.changed_at, doc };
      });
      const res = (await this.fetchJson(`${link.url}/api/standby/upload`, {
        method: 'POST',
        headers: { authorization: `Bearer ${link.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ docs }),
      })) as { applied: number; conflicts: number; refresh: { type: string; id: string; doc: Record<string, unknown> | null }[] };

      const first = rows[0].seq; const last = rows[rows.length - 1].seq;
      this.db.raw.prepare("UPDATE sync_outbox SET status='sent', sent_at=? WHERE status='pending' AND origin=0 AND seq BETWEEN ? AND ?")
        .run(new Date().toISOString(), first, last);
      this.applyRefresh(res.refresh ?? []);
      sent += docs.length; conflicts += res.conflicts ?? 0;
    }
    if (sent) this.logger.log(`Handed ${sent} change(s) made on this PC to the cloud${conflicts ? ` (${conflicts} for the owner to check)` : ''}.`);
    this.db.raw.prepare("DELETE FROM sync_outbox WHERE status='sent' AND sent_at < ?").run(new Date(Date.now() - 86400_000).toISOString());
    return { sent, conflicts };
  }

  /** The cloud's version wins until the owner decides (their choice then comes back through the normal copy). */
  private applyRefresh(items: { type: string; id: string; doc: Record<string, unknown> | null }[]): void {
    if (items.length === 0) return;
    const raw = this.db.raw;
    raw.pragma('foreign_keys = OFF');
    try {
      this.db.transaction(() => {
        raw.prepare('UPDATE sync_flags SET applying_cloud=1 WHERE id=1').run();
        try {
          for (const r of items) {
            if (!r.doc) { deleteDoc(raw, r.type, r.id); continue; }
            this.applyOne({ type: r.type, id: r.id, seq: 0, deleted: false, changedAt: '', doc: r.doc });
          }
        } finally {
          raw.prepare('UPDATE sync_flags SET applying_cloud=0 WHERE id=1').run();
        }
      });
    } finally {
      raw.pragma('foreign_keys = ON');
    }
    if (items.some((i) => i.type === 'settings')) this.settings.invalidate();
  }

  // ─── outages and the address screens move to ───────────────────────────────

  /** The cloud answered again: note how long it was out of reach (for the owner's "Free or paid?" page). */
  private cloudBack(): void {
    const since = this.cfg('down_since');
    if (!since) return;
    const ended = new Date().toISOString();
    const seconds = Math.round((Date.parse(ended) - Date.parse(since)) / 1000);
    const list = JSON.parse(this.cfg('episodes') ?? '[]') as { startedAt: string; endedAt: string; seconds: number }[];
    list.push({ startedAt: since, endedAt: ended, seconds });
    this.setCfg('episodes', JSON.stringify(list.slice(-100)));
    this.delCfg('down_since');
    this.lastHello = 0; // report it now
    this.logger.log(`The cloud can be reached again (it was out of reach for ${seconds} s).`);
  }

  private lastHello = 0;

  private async helloIfDue(): Promise<void> {
    if (Date.now() - this.lastHello < 60_000) return;
    const link = this.link();
    if (!link) return;
    const episodes = JSON.parse(this.cfg('episodes') ?? '[]');
    await this.fetchJson(`${link.url}/api/standby/hello`, {
      method: 'POST',
      headers: { authorization: `Bearer ${link.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ localUrl: this.localUrl(), episodes }),
    });
    this.delCfg('episodes');
    this.lastHello = Date.now();
  }

  /** How the shop's own screens can reach this PC (the owner can type a different one on the cloud). */
  localUrl(): string {
    if (process.env.STANDBY_LOCAL_URL) return process.env.STANDBY_LOCAL_URL;
    let ip = '127.0.0.1';
    for (const list of Object.values(os.networkInterfaces())) {
      for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) { ip = i.address; break; }
      if (ip !== '127.0.0.1') break;
    }
    return `http://${ip}:${process.env.PORT ?? '3000'}`;
  }

  // ─── helpers ───────────────────────────────────────────────────────────────

  private localDataCount(): number {
    // Everything pairing would delete counts: orders, bills, KOTs, payments, the menu, tables, and any staff
    // beyond the one default admin.
    const r = this.db.raw
      .prepare(
        `SELECT (SELECT COUNT(*) FROM orders)+(SELECT COUNT(*) FROM bills)+(SELECT COUNT(*) FROM kots)+(SELECT COUNT(*) FROM payments)
              +(SELECT COUNT(*) FROM menu_categories)+(SELECT COUNT(*) FROM menu_items)+(SELECT COUNT(*) FROM restaurant_tables)
              +(SELECT MAX(COUNT(*) - 1, 0) FROM users) AS n`,
      )
      .get() as { n: number };
    return r.n;
  }

  /** The cloud's copy becomes this PC's restaurant data. Done with the safety backup already taken. */
  private replaceLocalData(): void {
    const raw = this.db.raw;
    raw.pragma('foreign_keys = OFF');
    try {
      this.db.transaction(() => {
        raw.prepare('UPDATE sync_flags SET maintenance=1 WHERE id=1').run();
        for (const t of REPLACED_ON_PAIRING) raw.prepare(`DELETE FROM ${t}`).run();
        raw.prepare('DELETE FROM whatsapp_queue').run();
        raw.prepare('UPDATE sync_flags SET maintenance=0 WHERE id=1').run();
      });
    } finally {
      raw.pragma('foreign_keys = ON');
    }
  }

  private async fetchJson(url: string, init: RequestInit): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000), redirect: 'follow' });
    } catch (e) {
      throw new Error(`Cannot reach the cloud (${(e as Error).message}). Is this PC connected to the internet?`);
    }
    if (res.status === 401) throw new Error('The cloud does not accept this PC any more (the owner may have removed it). Remove the pairing here and pair again.');
    let body: unknown = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
      const msg = (body as { message?: string } | null)?.message;
      throw new BadRequestException(msg ?? `The cloud answered with an error (${res.status}).`);
    }
    return body;
  }
}

function normaliseUrl(raw: string): string {
  let u: URL;
  try { u = new URL(String(raw ?? '').trim()); } catch { throw new BadRequestException('That is not a web address. It looks like https://your-name.onrender.com'); }
  const local = /^(127\.0\.0\.1|localhost)$/.test(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new BadRequestException('The cloud address must start with https://');
  }
  return u.origin;
}
