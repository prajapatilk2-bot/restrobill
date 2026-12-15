import { BadRequestException, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { encryptBackup, decryptBackup, sha256Hex, type BackupManifest } from '@restrobill/shared/dist/backup-crypto';
import { SyncService } from './sync.service';

const KEEP_BACKUPS = 14;
const CHECK_EVERY_MS = 60 * 60 * 1000;
const BACKUP_EVERY_MS = 24 * 60 * 60 * 1000;

export interface CloudBackupStatus {
  passwordSet: boolean;
  lastBackupAt: string | null;
  lastBackupOk: boolean | null;
  lastError: string | null;
  files: { name: string; bytes: number; modifiedAt: string }[];
}

interface ExportPage {
  rows: Record<string, unknown>[];
  next: string | null;
}

/**
 * Daily download of the cloud copy to THIS PC, encrypted with the owner's backup
 * password. Free cloud plans are not a backup: this is the off-cloud copy.
 */
@Injectable()
export class CloudBackupService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CloudBackupService.name);
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(private readonly sync: SyncService) {}

  get dir(): string {
    return path.join(process.env.DATA_DIR ?? path.join(process.cwd(), 'data'), 'cloud-backups');
  }

  onApplicationBootstrap(): void {
    if (process.env.SYNC_DISABLED === '1') return;
    this.timer = setInterval(() => void this.maybeBackup(), CHECK_EVERY_MS);
    this.timer.unref();
    setTimeout(() => void this.maybeBackup(), 2 * 60_000).unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  setPassword(password: string): void {
    if (typeof password !== 'string' || password.length < 8) {
      throw new BadRequestException('Backup password must be at least 8 characters');
    }
    this.sync.setCfg('backup_passphrase', password);
  }

  private async maybeBackup(): Promise<void> {
    if (!this.sync.isPaired() || !this.sync.getCfg('backup_passphrase')) return;
    const last = this.sync.getCfg('backup_last_at');
    if (last && Date.now() - Date.parse(last) < BACKUP_EVERY_MS) return;
    try {
      await this.backupNow();
    } catch (err) {
      this.logger.warn(`Daily cloud backup failed: ${(err as Error).message}`);
    }
  }

  async backupNow(): Promise<CloudBackupStatus> {
    const passphrase = this.sync.getCfg('backup_passphrase');
    if (!this.sync.isPaired()) throw new BadRequestException('This PC is not linked to a cloud');
    if (!passphrase) throw new BadRequestException('Set a backup password first');
    if (this.busy) throw new BadRequestException('A backup is already running');
    this.busy = true;
    try {
      const lines: string[] = [];
      const counts: Record<string, number> = {};
      let restaurantId = '';
      let restaurantName = '';
      let cursor = '';
      for (let guard = 0; guard < 100_000; guard++) {
        const res = await this.sync.httpGet(`/api/sync/export?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        if (res.status !== 200) throw new Error(String(res.json.message ?? `Cloud answered HTTP ${res.status}`));
        const page = res.json as unknown as ExportPage;
        for (const row of page.rows) {
          lines.push(JSON.stringify(row));
          const kind = String(row.kind);
          counts[kind] = (counts[kind] ?? 0) + 1;
          if (kind === 'restaurant') {
            restaurantId = String(row.id);
            restaurantName = String(row.name);
          }
        }
        if (!page.next) break;
        cursor = page.next;
      }
      if (!restaurantId) throw new Error('Cloud export had no restaurant record');

      const manifest: BackupManifest = {
        kind: 'manifest',
        format: 1,
        restaurantId,
        restaurantName,
        createdAt: new Date().toISOString(),
        counts,
        dataSha256: sha256Hex(lines.join('\n')),
      };
      const plain = Buffer.from([...lines, JSON.stringify(manifest)].join('\n'), 'utf8');
      const encrypted = encryptBackup(plain, passphrase);

      fs.mkdirSync(this.dir, { recursive: true });
      const name = `cloud-backup-${manifest.createdAt.replace(/[:.]/g, '-')}.rbcb`;
      const finalPath = path.join(this.dir, name);
      const tmp = `${finalPath}.tmp`;
      fs.writeFileSync(tmp, encrypted);
      fs.renameSync(tmp, finalPath);

      // Prove the file we just wrote can be opened with the password.
      this.verifyFile(finalPath, passphrase, manifest.dataSha256);

      this.sync.setCfg('backup_last_at', manifest.createdAt);
      this.sync.setCfg('backup_last_ok', '1');
      this.sync.delCfg('backup_last_error');
      this.prune();
      this.logger.log(`Cloud backup saved: ${name} (${lines.length} records)`);
    } catch (err) {
      this.sync.setCfg('backup_last_ok', '0');
      this.sync.setCfg('backup_last_error', (err as Error).message.slice(0, 300));
      throw err;
    } finally {
      this.busy = false;
    }
    return this.status();
  }

  private verifyFile(file: string, passphrase: string, expectedSha: string): void {
    const text = decryptBackup(fs.readFileSync(file), passphrase).toString('utf8');
    const lines = text.split('\n');
    const manifest = JSON.parse(lines[lines.length - 1]) as BackupManifest;
    if (manifest.kind !== 'manifest' || sha256Hex(lines.slice(0, -1).join('\n')) !== expectedSha) {
      throw new Error('Backup verification failed: file does not match');
    }
  }

  private prune(): void {
    const files = fs.readdirSync(this.dir).filter((f) => f.endsWith('.rbcb')).sort();
    for (const f of files.slice(0, Math.max(0, files.length - KEEP_BACKUPS))) fs.unlinkSync(path.join(this.dir, f));
  }

  status(): CloudBackupStatus {
    let files: CloudBackupStatus['files'] = [];
    if (fs.existsSync(this.dir)) {
      files = fs
        .readdirSync(this.dir)
        .filter((f) => f.endsWith('.rbcb'))
        .sort()
        .reverse()
        .map((name) => {
          const st = fs.statSync(path.join(this.dir, name));
          return { name, bytes: st.size, modifiedAt: st.mtime.toISOString() };
        });
    }
    const ok = this.sync.getCfg('backup_last_ok');
    return {
      passwordSet: !!this.sync.getCfg('backup_passphrase'),
      lastBackupAt: this.sync.getCfg('backup_last_at'),
      lastBackupOk: ok === null ? null : ok === '1',
      lastError: this.sync.getCfg('backup_last_error'),
      files,
    };
  }
}
