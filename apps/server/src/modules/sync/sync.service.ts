import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as os from 'os';
import { DatabaseService } from '../../database/database.service';
import { SettingsService } from '../settings/settings.service';
import { EventsService } from '../events/events.service';
import { DOC_BUILDERS, enqueueBackfill } from './sync-entities';
import {
  SYNC_PROTOCOL,
  validateConfigPatch,
  type CloudConfigChange,
  type ConfigResult,
  type ExchangeRequest,
  type ExchangeResponse,
  type SyncEntityIn,
  type SyncEntityType,
} from '@restrobill/shared';

export type SyncState = 'not_paired' | 'blocked' | 'syncing' | 'retrying' | 'pending' | 'synced';

export interface SyncStatus {
  paired: boolean;
  state: SyncState;
  cloudUrl: string | null;
  restaurantName: string | null;
  pendingChanges: number;
  oldestPendingAt: string | null;
  deadLetters: number;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  nextRunAt: string | null;
  intervalMinutes: number;
  rejectedByCloudConfig: number;
}

export class SyncHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const REQUEST_TIMEOUT_MS = 100_000; // free Render needs up to ~1 min to wake up
const MAX_ROUNDS_PER_CYCLE = 20;
const DEFAULT_INTERVAL_MIN = 10;
const SENT_ROW_RETENTION_DAYS = 60;

@Injectable()
export class SyncService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SyncService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  private failures = 0;
  private batchSize = 100;
  private nextRunAt: Date | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly settings: SettingsService,
    private readonly events: EventsService,
  ) {}

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  onApplicationBootstrap(): void {
    if (process.env.SYNC_DISABLED === '1') {
      this.logger.warn('Cloud sync disabled by SYNC_DISABLED=1');
      return;
    }
    if (this.isPaired()) this.schedule(20_000 + Math.random() * 10_000);
  }

  onApplicationShutdown(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  // ─── Small config store (device_config) ───────────────────────────────────

  getCfg(key: string): string | null {
    const r = this.db.raw.prepare('SELECT value FROM device_config WHERE key=?').get(key) as { value: string } | undefined;
    return r ? r.value : null;
  }

  setCfg(key: string, value: string): void {
    this.db.raw
      .prepare('INSERT INTO device_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key, value);
  }

  delCfg(key: string): void {
    this.db.raw.prepare('DELETE FROM device_config WHERE key=?').run(key);
  }

  isPaired(): boolean {
    const r = this.db.raw.prepare('SELECT paired FROM sync_flags WHERE id=1').get() as { paired: number };
    return r.paired === 1 && !!this.getCfg('cloud_device_token');
  }

  get intervalMinutes(): number {
    const n = parseInt(this.getCfg('sync_interval_min') ?? '', 10);
    return Number.isFinite(n) && n >= 1 && n <= 60 ? n : DEFAULT_INTERVAL_MIN;
  }

  setIntervalMinutes(min: number): void {
    if (!Number.isInteger(min) || min < 1 || min > 60) throw new BadRequestException('Interval must be 1 to 60 minutes');
    this.setCfg('sync_interval_min', String(min));
    if (this.isPaired() && !this.running) this.schedule(this.nextDelayMs());
  }

  // ─── Pairing ──────────────────────────────────────────────────────────────

  static normalizeCloudUrl(raw: string): string {
    let u: URL;
    try {
      u = new URL(raw.trim());
    } catch {
      throw new BadRequestException('Cloud address is not a valid web address');
    }
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) {
      throw new BadRequestException('Cloud address must start with https://');
    }
    return `${u.protocol}//${u.host}`;
  }

  async pair(cloudUrlRaw: string, code: string): Promise<SyncStatus> {
    if (this.getCfg('standby_token')) {
      throw new ConflictException('This PC is the standby copy of your cloud (Admin, Shop PC). The older owner-report link cannot be used at the same time.');
    }
    // A PC the cloud has switched off (blocked) may be linked again with a new code; everything is re-sent.
    if (this.isPaired() && !this.getCfg('sync_blocked')) throw new ConflictException('This PC is already linked to a cloud. Unlink it first.');
    const cloudUrl = SyncService.normalizeCloudUrl(cloudUrlRaw);
    const cleanCode = (code ?? '').trim();
    if (cleanCode.length < 6 || cleanCode.length > 32) throw new BadRequestException('Pairing code looks wrong');

    let res: { status: number; json: Record<string, unknown> };
    try {
      res = await this.httpJson(`${cloudUrl}/api/pair/redeem`, null, {
        code: cleanCode,
        deviceId: this.db.deviceId,
        label: os.hostname().slice(0, 60),
      });
    } catch (err) {
      throw new BadGatewayException(`Could not reach the cloud: ${(err as Error).message}`);
    }
    if (res.status !== 200 || typeof res.json.deviceToken !== 'string') {
      throw new BadRequestException(String(res.json.message ?? `Cloud refused the code (HTTP ${res.status})`));
    }
    const restaurantId = String(res.json.restaurantId);

    const previousRestaurant = this.getCfg('cloud_restaurant_id');
    this.db.transaction(() => {
      this.setCfg('cloud_url', cloudUrl);
      this.setCfg('cloud_device_token', res.json.deviceToken as string);
      this.setCfg('cloud_restaurant_id', restaurantId);
      this.setCfg('cloud_restaurant_name', String(res.json.restaurantName ?? ''));
      this.setCfg('cloud_paired_at', new Date().toISOString());
      this.delCfg('sync_last_error');
      this.delCfg('sync_blocked');
      if (previousRestaurant && previousRestaurant !== restaurantId) {
        this.db.raw.prepare('DELETE FROM cloud_config_applied').run();
      }
      // Everything that exists now is uploaded; later changes are captured by triggers.
      this.db.raw.prepare('DELETE FROM sync_outbox').run();
      this.db.raw.prepare('UPDATE sync_flags SET paired=1 WHERE id=1').run();
      const n = enqueueBackfill(this.db.raw);
      this.logger.log(`Paired with cloud ${cloudUrl}; ${n} existing records queued for upload`);
    });
    this.failures = 0;
    this.batchSize = 100;
    this.schedule(1_000);
    return this.getStatus();
  }

  unpair(): SyncStatus {
    // On a standby PC the change log belongs to the standby copy: leave it alone.
    if (this.getCfg('standby_token')) return this.getStatus();
    this.db.transaction(() => {
      this.db.raw.prepare('UPDATE sync_flags SET paired=0 WHERE id=1').run();
      this.db.raw.prepare('DELETE FROM sync_outbox').run();
      for (const k of ['cloud_device_token', 'cloud_url', 'sync_blocked', 'sync_last_error']) this.delCfg(k);
    });
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.nextRunAt = null;
    return this.getStatus();
  }

  // ─── Scheduling ───────────────────────────────────────────────────────────

  syncNow(): void {
    if (!this.isPaired()) throw new BadRequestException('This PC is not linked to a cloud');
    this.delCfg('sync_blocked');
    this.failures = 0;
    this.schedule(200);
  }

  private nextDelayMs(): number {
    const base = this.intervalMinutes * 60_000;
    if (this.failures > 0) {
      return Math.min(30 * 60_000, 30_000 * 2 ** Math.min(this.failures - 1, 6)) * (0.8 + Math.random() * 0.4);
    }
    const pending = this.pendingCounts().pending;
    // Quiet restaurant: check in less often so the free cloud database can sleep.
    return (pending > 0 ? base : Math.max(base * 3, 30 * 60_000)) * (0.9 + Math.random() * 0.2);
  }

  private schedule(delayMs: number): void {
    if (this.stopped || process.env.SYNC_DISABLED === '1') return;
    if (this.timer) clearTimeout(this.timer);
    this.nextRunAt = new Date(Date.now() + delayMs);
    this.timer = setTimeout(() => void this.runCycle(), delayMs);
    this.timer.unref();
  }

  async runCycle(): Promise<void> {
    if (this.running || this.stopped || !this.isPaired() || this.getCfg('sync_blocked')) {
      return;
    }
    this.running = true;
    this.setCfg('sync_last_attempt_at', new Date().toISOString());
    try {
      await this.cycle();
      this.failures = 0;
      this.setCfg('sync_last_success_at', new Date().toISOString());
      this.delCfg('sync_last_error');
      this.pruneSent();
    } catch (err) {
      const e = err as Error;
      if (e instanceof SyncHttpError && (e.status === 401 || e.status === 403)) {
        this.setCfg('sync_blocked', '1');
        this.setCfg('sync_last_error', 'The cloud no longer accepts this PC. Link it again from Cloud Sync.');
        this.logger.error('Cloud rejected the device credential; sync paused');
      } else {
        this.failures += 1;
        this.setCfg('sync_last_error', e.message.slice(0, 300));
        this.logger.warn(`Sync failed (#${this.failures}): ${e.message}`);
      }
    } finally {
      this.running = false;
      if (this.isPaired() && !this.getCfg('sync_blocked')) this.schedule(this.nextDelayMs());
    }
  }

  // ─── One cycle: send batches until drained, then pull config ──────────────

  private async cycle(): Promise<void> {
    for (let round = 1; round <= MAX_ROUNDS_PER_CYCLE; round++) {
      const limit = this.batchSize;
      const batch = this.readBatch(limit);
      const results = this.unreportedResults();
      if (round > 1 && !batch && results.length === 0) return;

      const req: ExchangeRequest = {
        protocol: SYNC_PROTOCOL,
        batchId: batch ? `${this.db.deviceId}:${batch.minSeq}-${batch.maxSeq}` : crypto.randomUUID(),
        entities: batch?.entities ?? [],
        results,
        pullAfter: this.configCheckpoint(),
        clientTime: new Date().toISOString(),
        pending: this.pendingCounts().pending,
      };

      let resp: ExchangeResponse;
      try {
        resp = await this.exchange(req);
      } catch (err) {
        if (batch) this.noteBatchFailure(batch, err as Error);
        throw err;
      }
      if (batch && !(typeof resp.ackSeq === 'number' && resp.ackSeq >= batch.maxSeq)) {
        const e = new Error('Cloud answered without confirming the whole batch');
        this.noteBatchFailure(batch, e);
        throw e;
      }

      if (batch) this.markBatchSent(batch, resp);
      if (results.length) this.markResultsReported(results);
      if (this.batchSize < 100) this.batchSize = Math.min(100, this.batchSize * 2);

      let configHandled = 0;
      for (const change of resp.config ?? []) {
        this.applyConfigChange(change);
        configHandled++;
      }
      const full = !!batch && batch.rowCount >= limit;
      if (!full && configHandled === 0) return;
    }
  }

  // ─── Reading a batch (consistent snapshot) ────────────────────────────────

  private readBatch(limit: number): { entities: SyncEntityIn[]; minSeq: number; maxSeq: number; rowCount: number } | null {
    const raw = this.db.raw;
    return raw
      .transaction(() => {
        const rows = raw
          .prepare(
            `SELECT seq, entity, entity_id, op, changed_at FROM sync_outbox
             WHERE status='pending' ORDER BY seq LIMIT ?`,
          )
          .all(limit) as { seq: number; entity: SyncEntityType; entity_id: string; op: 'upsert' | 'delete'; changed_at: string }[];
        if (rows.length === 0) return null;

        const byEntity = new Map<string, (typeof rows)[number]>();
        for (const r of rows) byEntity.set(`${r.entity}\u0000${r.entity_id}`, r); // later row wins

        const entities: SyncEntityIn[] = [];
        for (const r of byEntity.values()) {
          const doc = r.op === 'delete' ? null : DOC_BUILDERS[r.entity](raw, r.entity_id);
          const op: 'upsert' | 'delete' = doc === null ? 'delete' : 'upsert';
          entities.push({ type: r.entity, id: r.entity_id, seq: r.seq, op, changedAt: r.changed_at, doc });
        }
        entities.sort((a, b) => a.seq - b.seq);
        return { entities, minSeq: rows[0].seq, maxSeq: rows[rows.length - 1].seq, rowCount: rows.length };
      })
      .deferred();
  }

  private markBatchSent(
    batch: { minSeq: number; maxSeq: number },
    resp: ExchangeResponse,
  ): void {
    const now = new Date().toISOString();
    this.db.transaction(() => {
      for (const rej of resp.rejected ?? []) {
        this.db.raw
          .prepare(
            `UPDATE sync_outbox SET status='dead', last_error=?
             WHERE status='pending' AND entity=? AND entity_id=? AND seq BETWEEN ? AND ?`,
          )
          .run(String(rej.reason).slice(0, 300), rej.type, rej.id, batch.minSeq, batch.maxSeq);
        this.logger.error(`Cloud rejected ${rej.type} ${rej.id}: ${rej.reason}`);
      }
      this.db.raw
        .prepare(`UPDATE sync_outbox SET status='sent', sent_at=? WHERE status='pending' AND seq BETWEEN ? AND ?`)
        .run(now, batch.minSeq, batch.maxSeq);
    });
  }

  private noteBatchFailure(batch: { minSeq: number; maxSeq: number; entities: SyncEntityIn[] }, err: Error): void {
    this.db.raw
      .prepare(
        `UPDATE sync_outbox SET attempts=attempts+1, last_error=?
         WHERE status='pending' AND seq BETWEEN ? AND ?`,
      )
      .run(err.message.slice(0, 300), batch.minSeq, batch.maxSeq);

    const permanent = err instanceof SyncHttpError && [400, 413, 422].includes(err.status);
    if (!permanent && this.failures < 2) return;
    if (this.batchSize > 1) {
      this.batchSize = Math.max(1, Math.floor(this.batchSize / 2));
      return;
    }
    // One record on its own keeps failing: park it so the rest can flow.
    const worst = this.db.raw
      .prepare(`SELECT MAX(attempts) a FROM sync_outbox WHERE status='pending' AND seq BETWEEN ? AND ?`)
      .get(batch.minSeq, batch.maxSeq) as { a: number };
    if (permanent || worst.a >= 10) {
      this.db.raw
        .prepare(`UPDATE sync_outbox SET status='dead' WHERE status='pending' AND seq BETWEEN ? AND ?`)
        .run(batch.minSeq, batch.maxSeq);
      this.logger.error(`Parked ${batch.entities.length} record(s) in the failed list: ${err.message}`);
    }
  }

  // ─── HTTP ─────────────────────────────────────────────────────────────────

  private async exchange(req: ExchangeRequest): Promise<ExchangeResponse> {
    const url = this.getCfg('cloud_url');
    const token = this.getCfg('cloud_device_token');
    if (!url || !token) throw new Error('Not linked to a cloud');
    let res: { status: number; json: Record<string, unknown> };
    try {
      res = await this.httpJson(`${url}/api/sync/exchange`, token, req);
    } catch (err) {
      const e = err as Error;
      throw new Error(e.name === 'TimeoutError' ? 'Cloud did not answer in time' : `Cannot reach the cloud (${e.message})`);
    }
    if (res.status === 200 && res.json.ok === true) return res.json as unknown as ExchangeResponse;
    throw new SyncHttpError(res.status, String(res.json.message ?? `Cloud answered HTTP ${res.status}`));
  }

  /** Never sends the token anywhere except the paired cloud URL. */
  async httpJson(url: string, token: string | null, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    let json: Record<string, unknown> = {};
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      /* non-JSON body */
    }
    return { status: res.status, json };
  }

  async httpGet(path: string): Promise<{ status: number; json: Record<string, unknown> }> {
    const url = this.getCfg('cloud_url');
    const token = this.getCfg('cloud_device_token');
    if (!url || !token) throw new Error('Not linked to a cloud');
    const res = await fetch(`${url}${path}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    let json: Record<string, unknown> = {};
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      /* non-JSON */
    }
    return { status: res.status, json };
  }

  // ─── Stage 2: cloud → PC menu/settings changes ────────────────────────────

  private configCheckpoint(): number {
    const r = this.db.raw.prepare('SELECT COALESCE(MAX(version),0) v FROM cloud_config_applied').get() as { v: number };
    return r.v;
  }

  private unreportedResults(): ConfigResult[] {
    return (
      this.db.raw
        .prepare('SELECT version, status, reason FROM cloud_config_applied WHERE reported=0 ORDER BY version LIMIT 100')
        .all() as { version: number; status: 'applied' | 'rejected'; reason: string | null }[]
    ).map((r) => ({ version: r.version, status: r.status, ...(r.reason ? { reason: r.reason } : {}) }));
  }

  private markResultsReported(results: ConfigResult[]): void {
    const stmt = this.db.raw.prepare('UPDATE cloud_config_applied SET reported=1 WHERE version=?');
    this.db.transaction(() => results.forEach((r) => stmt.run(r.version)));
  }

  /**
   * Rules (who wins):
   *  - Only allow-listed fields of existing menu items / categories / 3 settings fields.
   *  - If this PC edited the same record after the copy the owner edited
   *    (local change with seq > baseSeq), the PC wins and the cloud change is rejected.
   *  - Otherwise the cloud change wins and is applied.
   *  - Bills, payments and order price snapshots are never touched.
   */
  applyConfigChange(change: CloudConfigChange): void {
    const done = this.db.raw.prepare('SELECT 1 FROM cloud_config_applied WHERE version=?').get(change.version);
    if (done) return;

    const record = (status: 'applied' | 'rejected', reason?: string) =>
      this.db.raw
        .prepare(
          `INSERT OR IGNORE INTO cloud_config_applied(version,entity,entity_id,status,reason,applied_at)
           VALUES(?,?,?,?,?,?)`,
        )
        .run(change.version, change.entity, change.entityId, status, reason ?? null, new Date().toISOString());

    const check = validateConfigPatch(change.entity, change.patch);
    if (!check.ok) {
      record('rejected', check.reason);
      return;
    }
    const patch = check.patch;

    let appliedMenuItem: string | null = null;
    this.db.transaction(() => {
      const flag = this.db.raw.prepare('UPDATE sync_flags SET applying_cloud=? WHERE id=1');
      flag.run(1);
      try {
        const entityKey = change.entity === 'settings' ? '1' : change.entityId;
        const exists =
          change.entity === 'menu_item'
            ? this.db.raw.prepare('SELECT 1 FROM menu_items WHERE id=?').get(entityKey)
            : change.entity === 'menu_category'
              ? this.db.raw.prepare('SELECT 1 FROM menu_categories WHERE id=?').get(entityKey)
              : this.db.raw.prepare('SELECT 1 FROM restaurant_settings WHERE id=1').get();
        if (!exists) {
          record('rejected', 'Record no longer exists on the PC');
          return;
        }
        const localEdit = this.db.raw
          .prepare(
            `SELECT 1 FROM sync_outbox WHERE entity=? AND entity_id=? AND origin=0 AND seq > ? LIMIT 1`,
          )
          .get(change.entity, entityKey, change.baseSeq);
        if (localEdit) {
          record('rejected', 'Changed on the PC after the cloud copy was made; the PC version was kept');
          return;
        }

        if (change.entity === 'menu_item') {
          const cols: string[] = [];
          const vals: unknown[] = [];
          for (const [k, v] of Object.entries(patch)) {
            if (k === 'archived') {
              cols.push('archived_at=?');
              vals.push(v ? new Date().toISOString() : null);
            } else if (typeof v === 'boolean') {
              cols.push(`${k}=?`);
              vals.push(v ? 1 : 0);
            } else {
              cols.push(`${k}=?`);
              vals.push(v);
            }
          }
          this.db.raw.prepare(`UPDATE menu_items SET ${cols.join(',')} WHERE id=?`).run(...vals, change.entityId);
          appliedMenuItem = change.entityId;
        } else if (change.entity === 'menu_category') {
          const cols: string[] = [];
          const vals: unknown[] = [];
          for (const [k, v] of Object.entries(patch)) {
            cols.push(`${k}=?`);
            vals.push(typeof v === 'boolean' ? (v ? 1 : 0) : v);
          }
          this.db.raw.prepare(`UPDATE menu_categories SET ${cols.join(',')} WHERE id=?`).run(...vals, change.entityId);
        } else {
          this.settings.update({
            ...(patch.restaurant_name !== undefined ? { restaurantName: String(patch.restaurant_name) } : {}),
            ...(patch.address !== undefined ? { address: String(patch.address) } : {}),
            ...(patch.phone !== undefined ? { phone: String(patch.phone) } : {}),
          });
        }
        record('applied');
      } finally {
        this.db.raw.prepare('UPDATE sync_flags SET applying_cloud=0 WHERE id=1').run();
      }
    });
    if (appliedMenuItem) this.events.emit('menu.item_updated', { itemId: appliedMenuItem, action: 'updated' });
  }

  // ─── Status / dead letters ────────────────────────────────────────────────

  private pendingCounts(): { pending: number; oldest: string | null } {
    const r = this.db.raw
      .prepare(
        `SELECT COUNT(DISTINCT entity || ':' || entity_id) c, MIN(changed_at) oldest
         FROM sync_outbox WHERE status='pending'`,
      )
      .get() as { c: number; oldest: string | null };
    return { pending: r.c, oldest: r.oldest };
  }

  getStatus(): SyncStatus {
    const paired = this.isPaired();
    const { pending, oldest } = this.pendingCounts();
    const dead = (this.db.raw.prepare(`SELECT COUNT(DISTINCT entity || ':' || entity_id) c FROM sync_outbox WHERE status='dead'`).get() as { c: number }).c;
    const lastSuccessAt = this.getCfg('sync_last_success_at');
    const blocked = !!this.getCfg('sync_blocked');
    let state: SyncState;
    if (!paired) state = 'not_paired';
    else if (blocked) state = 'blocked';
    else if (this.running) state = 'syncing';
    else if (this.failures > 0) state = 'retrying';
    else if (pending > 0 || !lastSuccessAt) state = 'pending';
    else state = 'synced';
    const rejected = (this.db.raw.prepare(`SELECT COUNT(*) c FROM cloud_config_applied WHERE status='rejected'`).get() as { c: number }).c;
    return {
      paired,
      state,
      cloudUrl: paired ? this.getCfg('cloud_url') : null,
      restaurantName: paired ? this.getCfg('cloud_restaurant_name') : null,
      pendingChanges: pending,
      oldestPendingAt: oldest,
      deadLetters: dead,
      lastSuccessAt,
      lastAttemptAt: this.getCfg('sync_last_attempt_at'),
      lastError: this.getCfg('sync_last_error'),
      consecutiveFailures: this.failures,
      nextRunAt: paired && this.nextRunAt ? this.nextRunAt.toISOString() : null,
      intervalMinutes: this.intervalMinutes,
      rejectedByCloudConfig: rejected,
    };
  }

  listDeadLetters(): { entity: string; entityId: string; reason: string | null; lastSeq: number; changedAt: string }[] {
    return (
      this.db.raw
        .prepare(
          `SELECT entity, entity_id, MAX(last_error) reason, MAX(seq) lastSeq, MAX(changed_at) changedAt
           FROM sync_outbox WHERE status='dead' GROUP BY entity, entity_id ORDER BY lastSeq DESC LIMIT 200`,
        )
        .all() as { entity: string; entity_id: string; reason: string | null; lastSeq: number; changedAt: string }[]
    ).map((r) => ({ entity: r.entity, entityId: r.entity_id, reason: r.reason, lastSeq: r.lastSeq, changedAt: r.changedAt }));
  }

  retryDeadLetters(): number {
    const r = this.db.raw.prepare(`UPDATE sync_outbox SET status='pending', attempts=0, last_error=NULL WHERE status='dead'`).run();
    if (r.changes > 0 && this.isPaired()) this.syncNow();
    return r.changes;
  }

  private pruneSent(): void {
    const cutoff = new Date(Date.now() - SENT_ROW_RETENTION_DAYS * 86_400_000).toISOString();
    this.db.raw.prepare(`DELETE FROM sync_outbox WHERE status='sent' AND sent_at < ?`).run(cutoff);
  }
}
