import { Injectable, Logger } from '@nestjs/common';
import Database from 'better-sqlite3';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { ALL_MIGRATIONS } from './migrations/all-migrations';

@Injectable()
export class DatabaseService {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly db: Database.Database;
  private readonly _deviceId: string;

  constructor() {
    const dataDir = process.env.DATA_DIR ?? path.join(process.cwd(), 'data');
    fs.mkdirSync(dataDir, { recursive: true });

    const dbPath = path.join(dataDir, 'restrobill.db');
    this.db = new Database(dbPath);

    // WAL mode for concurrent reads + crash safety
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('foreign_keys = ON');

    this.runMigrations();
    this._deviceId = this.getOrCreateDeviceId();
    this.integrityCheck();
    this.scheduleBackup(dataDir, dbPath);

    this.logger.log(`Database ready at ${dbPath} (device: ${this._deviceId})`);
  }

  get deviceId(): string {
    return this._deviceId;
  }

  // ─── Migration runner ────────────────────────────────────────────────────

  private runMigrations(): void {
    // Ensure the migrations table exists first
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS migrations (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL UNIQUE,
        applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
      )
    `);

    const applied = new Set(
      (
        this.db
          .prepare<[], { name: string }>('SELECT name FROM migrations')
          .all() as { name: string }[]
      ).map((r) => r.name),
    );

    for (const m of ALL_MIGRATIONS) {
      if (applied.has(m.name)) continue;
      this.logger.log(`Applying migration: ${m.name}`);
      const run = this.db.transaction(() => {
        this.db.exec(m.sql);
        this.db.prepare('INSERT INTO migrations(name) VALUES(?)').run(m.name);
      });
      run();
    }
  }

  // ─── Device identity ─────────────────────────────────────────────────────

  private getOrCreateDeviceId(): string {
    const row = this.db
      .prepare<[string], { value: string }>(
        "SELECT value FROM device_config WHERE key = ?",
      )
      .get('device_id') as { value: string } | undefined;

    if (row) return row.value;

    const id = crypto.randomUUID();
    this.db
      .prepare("INSERT INTO device_config(key,value) VALUES(?,?)")
      .run('device_id', id);
    return id;
  }

  // ─── Integrity check ─────────────────────────────────────────────────────

  integrityCheck(): boolean {
    const result = this.db.pragma('integrity_check') as { integrity_check: string }[];
    const ok = result[0]?.integrity_check === 'ok';
    if (!ok) {
      this.logger.error(`Database integrity check FAILED: ${JSON.stringify(result)}`);
    } else {
      this.logger.log('Database integrity check: OK');
    }
    return ok;
  }

  // ─── Backup ──────────────────────────────────────────────────────────────

  private scheduleBackup(dataDir: string, dbPath: string): void {
    const backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });

    const doBackup = () => {
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const dest = path.join(backupDir, `restrobill-${ts}.db`);
      this.db.backup(dest).catch((err: Error) =>
        this.logger.error(`Backup failed: ${err.message}`),
      );
      // Keep only last 24 backups
      const files = fs.readdirSync(backupDir).sort();
      if (files.length > 24) {
        files.slice(0, files.length - 24).forEach((f) =>
          fs.unlinkSync(path.join(backupDir, f)),
        );
      }
    };

    // Backup on startup
    doBackup();
    // Backup every hour
    setInterval(doBackup, 60 * 60 * 1000);

    this.logger.log(`Auto-backup enabled → ${backupDir}`);
  }

  // ─── Raw access (used by repositories) ──────────────────────────────────

  get raw(): Database.Database {
    return this.db;
  }

  prepare<P extends unknown[], R>(sql: string): Database.Statement<P, R> {
    return this.db.prepare<P, R>(sql);
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }
}
