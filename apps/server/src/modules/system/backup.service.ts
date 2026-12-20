import { Injectable, Logger, BadRequestException, NotFoundException, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import Database from 'better-sqlite3';
import { DatabaseService } from '../../database/database.service';
import { dataDir, isInstalled } from '../../version';
import { isCloud } from '../../cloud/role';

export interface BackupInfo {
  name: string;
  bytes: number;
  createdAt: string;
  /** auto = daily, manual = the "Back up now" button, safety = made before a restore */
  kind: 'auto' | 'manual' | 'safety';
}

const KEEP_REGULAR = 30;   // daily + manual backups
const KEEP_SAFETY = 10;
const NAME_RE = /^(restrobill|pre-restore)-[0-9T-]+(-manual)?\.db$/;

@Injectable()
export class BackupService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(BackupService.name);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly db: DatabaseService) {}

  private get dir(): string {
    const d = path.join(dataDir(), 'backups');
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  onApplicationBootstrap(): void {
    // one backup a day: checked a minute after start and then every hour
    setTimeout(() => void this.ensureDaily(), 60_000);
    this.timer = setInterval(() => void this.ensureDaily(), 60 * 60_000);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private stamp(): string {
    const d = new Date();
    const p = (n: number): string => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  async ensureDaily(): Promise<void> {
    try {
      const last = this.list().find((b) => b.kind !== 'safety');
      if (!last || Date.now() - new Date(last.createdAt).getTime() > 23 * 3600_000) await this.backupNow('auto');
    } catch (e) {
      this.logger.error(`Daily backup failed: ${(e as Error).message}`);
    }
  }

  async backupNow(kind: 'auto' | 'manual' = 'manual'): Promise<BackupInfo> {
    const name = `restrobill-${this.stamp()}${kind === 'manual' ? '-manual' : ''}.db`;
    const dest = path.join(this.dir, name);
    await this.backupFile(dest);
    this.prune();
    const st = fs.statSync(dest);
    this.logger.log(`Backup saved: ${name}`);
    return { name, bytes: st.size, createdAt: st.mtime.toISOString(), kind };
  }

  /** Copies the live database and makes the copy ONE self-contained file (no -wal / -shm side files). */
  private async backupFile(dest: string): Promise<void> {
    await this.db.backupTo(dest);
    const c = new Database(dest);
    try {
      c.pragma('wal_checkpoint(TRUNCATE)');
      c.pragma('journal_mode = DELETE');
    } finally {
      c.close();
    }
    for (const ext of ['-wal', '-shm']) fs.rmSync(`${dest}${ext}`, { force: true });
  }

  list(): BackupInfo[] {
    return fs.readdirSync(this.dir)
      .filter((n) => NAME_RE.test(n))
      .map((name): BackupInfo => {
        const st = fs.statSync(path.join(this.dir, name));
        return { name, bytes: st.size, createdAt: st.mtime.toISOString(), kind: name.startsWith('pre-restore') ? 'safety' : name.endsWith('-manual.db') ? 'manual' : 'auto' };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private prune(): void {
    const all = this.list();
    all.filter((b) => b.kind !== 'safety').slice(KEEP_REGULAR).forEach((b) => fs.rmSync(path.join(this.dir, b.name), { force: true }));
    all.filter((b) => b.kind === 'safety').slice(KEEP_SAFETY).forEach((b) => fs.rmSync(path.join(this.dir, b.name), { force: true }));
  }

  /**
   * Restore a backup. Today's data is first saved as a "safety" backup. The chosen backup is checked (it must be a
   * healthy RestroBill database) and placed next to the live database; the app restarts and swaps it in at start-up.
   */
  async restore(name: string): Promise<{ restarting: boolean; safetyBackup: string }> {
    // On the cloud the working copy is rebuilt from PostgreSQL every time the
    // server starts, so restoring a file here would be undone a moment later
    // while the screen said "restored". Refuse instead of pretending.
    if (isCloud()) {
      throw new BadRequestException(
        'On the cloud, your data lives in the cloud database (PostgreSQL/Neon), not in this file, ' +
          'so a file restore here would be undone at the next start. Nothing was changed. ' +
          'Restore from the cloud database provider\'s own backup instead.',
      );
    }
    if (!NAME_RE.test(name)) throw new BadRequestException('That is not a backup file name.');
    const src = path.join(this.dir, name);
    if (!fs.existsSync(src)) throw new NotFoundException('Backup not found.');

    const probe = new Database(src, { readonly: true, fileMustExist: true });
    try {
      const integrity = (probe.pragma('integrity_check') as { integrity_check: string }[])[0]?.integrity_check;
      const hasUsers = probe.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get();
      if (integrity !== 'ok' || !hasUsers) throw new BadRequestException('This backup file is damaged or is not a RestroBill backup. Nothing was changed.');
    } finally {
      probe.close();
    }

    const safety = `pre-restore-${this.stamp()}.db`;
    await this.backupFile(path.join(this.dir, safety));
    const live = path.join(dataDir(), 'restrobill.db');
    fs.copyFileSync(src, `${live}.restore-pending`);
    this.logger.warn(`Restore of ${name} prepared (safety copy: ${safety}). Restarting.`);

    const restarting = isInstalled();
    // The Windows service wrapper starts the app again by itself; the swap happens before the database opens.
    if (restarting) setTimeout(() => process.exit(0), 1500);
    return { restarting, safetyBackup: safety };
  }
}
