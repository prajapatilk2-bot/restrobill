import { Injectable, Logger, BadRequestException, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { spawn, execFile } from 'child_process';
import { DatabaseService } from '../../database/database.service';
import { APP_ROOT, appVersion, dataDir, isInstalled } from '../../version';
import { verifyManifest, isNewer, canUpdateFrom, resolvePackageUrl, ManifestError, type UpdateManifest } from '../../installer/lib/manifest';

export interface UpdateStatus {
  currentVersion: string;
  installed: boolean;
  manifestUrl: string | null;
  lastCheckAt: string | null;
  lastCheckError: string | null;
  available: { version: string; notes: string; publishedAt: string } | null;
  /** idle | downloading | updating | done | rolled_back | failed */
  state: string;
  lastResult: { ok: boolean; rolledBack: boolean; from: string; to: string; reason?: string; finishedAt: string } | null;
}

const CHECK_EVERY_MS = 6 * 3600_000;

@Injectable()
export class UpdateService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(UpdateService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private latest: UpdateManifest | null = null;
  private manifestUrlUsed: string | null = null;
  private lastCheckAt: string | null = null;
  private lastCheckError: string | null = null;
  private downloading = false;

  constructor(private readonly db: DatabaseService) {}

  onApplicationBootstrap(): void {
    if (!isInstalled() && process.env.RESTROBILL_UPDATE_CHECK !== '1') return;   // developers: no automatic checks
    setTimeout(() => void this.check().catch(() => undefined), 45_000);
    this.timer = setInterval(() => void this.check().catch(() => undefined), CHECK_EVERY_MS);
  }

  onApplicationShutdown(): void { if (this.timer) clearInterval(this.timer); }

  // ─── where the update information lives ──────────────────────────────────

  private cfgGet(k: string): string | null {
    return (this.db.raw.prepare('SELECT value FROM device_config WHERE key=?').get(k) as { value: string } | undefined)?.value ?? null;
  }
  private cfgSet(k: string, v: string): void {
    this.db.raw.prepare('INSERT INTO device_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);
  }

  manifestUrl(): string | null {
    const fromEnv = process.env.UPDATE_MANIFEST_URL?.trim();
    if (fromEnv) return fromEnv;
    const fromDb = this.cfgGet('update_manifest_url');
    if (fromDb) return fromDb;
    try {
      const baked = fs.readFileSync(path.join(APP_ROOT, 'update-url.txt'), 'utf8').trim();
      if (baked) return baked;
    } catch { /* none baked in */ }
    return null;
  }

  setManifestUrl(url: string): void {
    const u = url.trim();
    if (u && !/^https:\/\//i.test(u) && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/)/i.test(u)) {
      throw new BadRequestException('The update address must start with https://');
    }
    this.cfgSet('update_manifest_url', u);
  }

  private publicKey(): string {
    const f = path.join(APP_ROOT, 'update-public.pem');
    if (!fs.existsSync(f)) throw new BadRequestException('This copy of RestroBill has no update key, so it cannot install updates.');
    return fs.readFileSync(f, 'utf8');
  }

  // ─── checking ────────────────────────────────────────────────────────────

  async check(): Promise<UpdateStatus> {
    const url = this.manifestUrl();
    this.lastCheckAt = new Date().toISOString();
    if (!url) {
      this.lastCheckError = 'No update address is set.';
      return this.status();
    }
    try {
      const [mb, sb] = await Promise.all([this.fetchBuf(url, 1_000_000), this.fetchBuf(`${url}.sig`, 10_000)]);
      const m = verifyManifest(mb, sb.toString('utf8'), this.publicKey());     // signature first; refuses anything else
      this.manifestUrlUsed = url;
      this.latest = isNewer(m.version, appVersion()) && canUpdateFrom(m, appVersion()) ? m : null;
      this.lastCheckError = null;
    } catch (e) {
      this.latest = null;
      this.lastCheckError = e instanceof ManifestError ? e.message : `Could not check for updates: ${(e as Error).message}`;
      this.logger.warn(this.lastCheckError);
    }
    return this.status();
  }

  private async fetchBuf(url: string, maxBytes: number): Promise<Buffer> {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error('The file is larger than expected.');
    return buf;
  }

  // ─── installing ──────────────────────────────────────────────────────────

  async apply(): Promise<{ started: boolean }> {
    if (!isInstalled() && process.env.RESTROBILL_ALLOW_DEV_UPDATE !== '1') {
      throw new BadRequestException('Updates only work on a PC installed with RestroBill-Setup.exe.');
    }
    if (this.downloading) throw new BadRequestException('An update is already being downloaded.');
    if (!this.latest || !this.manifestUrlUsed) await this.check();
    const m = this.latest;
    if (!m || !this.manifestUrlUsed) throw new BadRequestException('There is no newer version to install.');

    this.downloading = true;
    const udir = path.join(dataDir(), 'updates', m.version);
    fs.mkdirSync(udir, { recursive: true });
    const pkg = path.join(udir, 'update.tgz');
    try {
      this.writeState('downloading', { to: m.version });
      const res = await fetch(resolvePackageUrl(this.manifestUrlUsed, m.packageUrl), { signal: AbortSignal.timeout(15 * 60_000), redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} while downloading`);
      const hash = crypto.createHash('sha256');
      let size = 0;
      const out = fs.createWriteStream(pkg);
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > m.size) throw new Error('The download is larger than the update says.');
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()));
      }
      await new Promise<void>((r, j) => { out.end(); out.on('finish', () => r()); out.on('error', j); });
      if (size !== m.size || hash.digest('hex') !== m.sha256) throw new Error('The downloaded update does not match its checksum. It was NOT installed.');
    } catch (e) {
      fs.rmSync(udir, { recursive: true, force: true });
      this.writeState('failed', { to: m.version, reason: (e as Error).message });
      throw new BadRequestException((e as Error).message);
    } finally {
      this.downloading = false;
    }

    await this.startUpdater(pkg, m.version);
    return { started: true };
  }

  /** Starts the updater OUTSIDE the service (the task scheduler), because the service has to be stopped to replace its files. */
  private async startUpdater(pkg: string, newVersion: string): Promise<void> {
    const root = path.resolve(APP_ROOT, '..');
    const job = {
      packagePath: pkg, newVersion, oldVersion: appVersion(), appDir: APP_ROOT, dataDir: dataDir(),
      rootDir: root, port: Number.parseInt(process.env.PORT ?? '3000', 10), nssm: path.join(root, 'tools', 'nssm.exe'),
    };
    const jobFile = path.join(dataDir(), 'updates', 'job.json');
    fs.writeFileSync(jobFile, JSON.stringify(job, null, 2));
    const nodeExe = process.execPath;
    const cli = path.join(APP_ROOT, 'apps', 'server', 'dist', 'installer', 'cli.js');
    this.writeState('updating', { to: newVersion });

    if (process.platform === 'win32') {
      const tr = `"${nodeExe}" "${cli}" updater --job "${jobFile}"`;
      const run = (args: string[]): Promise<void> => new Promise((resolve, reject) =>
        execFile('schtasks.exe', args, { windowsHide: true }, (err, _o, e) => (err ? reject(new Error(String(e) || err.message)) : resolve())));
      await run(['/Create', '/TN', 'RestroBill Update', '/SC', 'ONCE', '/ST', '23:59', '/RU', 'SYSTEM', '/RL', 'HIGHEST', '/F', '/TR', tr]);
      await run(['/Run', '/TN', 'RestroBill Update']);
    } else {
      spawn(nodeExe, [cli, 'updater', '--job', jobFile], { detached: true, stdio: 'ignore' }).unref();
    }
  }

  private writeState(state: string, extra: Record<string, unknown> = {}): void {
    const dir = path.join(dataDir(), 'updates');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'update-status.json'), JSON.stringify({ state, at: new Date().toISOString(), ...extra }, null, 2));
  }

  status(): UpdateStatus {
    const read = <T>(f: string): T | null => {
      try { return JSON.parse(fs.readFileSync(path.join(dataDir(), 'updates', f), 'utf8')) as T; } catch { return null; }
    };
    const st = read<{ state: string; to?: string }>('update-status.json');
    const result = read<NonNullable<UpdateStatus['lastResult']>>('update-result.json');
    return {
      currentVersion: appVersion(),
      installed: isInstalled(),
      manifestUrl: this.manifestUrl(),
      lastCheckAt: this.lastCheckAt,
      lastCheckError: this.lastCheckError,
      available: this.latest ? { version: this.latest.version, notes: this.latest.notes, publishedAt: this.latest.publishedAt } : null,
      state: this.downloading ? 'downloading' : st?.state ?? 'idle',
      lastResult: result,
    };
  }
}
