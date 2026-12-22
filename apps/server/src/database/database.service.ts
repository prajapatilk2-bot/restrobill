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
    DatabaseService.applyPendingRestore(dbPath);
    this.db = new Database(dbPath);

    // WAL mode for concurrent reads + crash safety
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('foreign_keys = ON');

    this.runMigrations();
    this._deviceId = this.getOrCreateDeviceId();
    this.integrityCheck();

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
      if (!m.rebuildsTables) { run(); continue; }
      // A rebuilt table can only be dropped with foreign keys switched off, and SQLite ignores that switch inside a
      // transaction. This is the order the SQLite manual gives for rebuilding a table.
      this.db.pragma('foreign_keys = OFF');
      try {
        run();
        const broken = this.db.pragma('foreign_key_check') as unknown[];
        if (broken.length) throw new Error(`Migration ${m.name} left ${broken.length} broken links between rows`);
      } finally {
        this.db.pragma('foreign_keys = ON');
      }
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

  // ─── Backup / restore (scheduling and the Admin buttons live in modules/system/backup.service.ts) ───

  /** Copies the live database to `dest` (safe while the app is running). */
  backupTo(dest: string): Promise<unknown> {
    return this.db.backup(dest);
  }

  /**
   * A restore from Admin leaves `restrobill.db.restore-pending` next to the database and restarts the app.
   * At the next start (before the database is opened) it replaces the live database.
   */
  private static applyPendingRestore(dbPath: string): void {
    const pending = `${dbPath}.restore-pending`;
    if (!fs.existsSync(pending)) return;
    for (const ext of ['-wal', '-shm']) fs.rmSync(`${dbPath}${ext}`, { force: true });
    fs.rmSync(dbPath, { force: true });
    fs.renameSync(pending, dbPath);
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
