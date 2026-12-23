import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  NotFoundException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { isCloud } from '../../cloud/role';
import * as crypto from 'crypto';
import { DatabaseService } from '../../database/database.service';
import type { User, UserRole } from '@restrobill/shared';

export interface JwtPayload {
  sub: string; // userId
  role: UserRole;
  name: string;
  /** set while one request runs, when a manager approved it (never inside the token) */
  approvedBy?: string;
}

export interface UserRow {
  id: string;
  name: string;
  role: UserRole;
  pin_hash: string;
  is_active: number;
  pin_changed_at: string | null;
  created_at: string;
  updated_at: string;
  device_id: string;
}

const MAX_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 5;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private static readonly SALT_ROUNDS = 10;

  constructor(
    private readonly db: DatabaseService,
    private readonly jwt: JwtService,
  ) {}

  async login(userId: string, pin: string, setupKey?: string): Promise<{ token: string; user: User; requirePinChange: boolean }> {
    const row = this.db
      .prepare<[string], UserRow>('SELECT * FROM users WHERE id = ? AND is_active = 1')
      .get(userId) as UserRow | undefined;

    if (!row) throw new UnauthorizedException('User not found or inactive');

    // Rate-limit check
    this.checkRateLimit(userId);

    const match = await bcrypt.compare(pin, row.pin_hash);
    if (!match) {
      this.recordFailedAttempt(userId);
      throw new UnauthorizedException('Incorrect PIN');
    }

    // The cloud is on the public internet. Until the owner has replaced the default PIN, anyone who finds the address could
    // log in with it and take the restaurant. So the first login there also needs SETUP_KEY, which only the owner can read
    // (in Render). On the billing PC (inside the shop) nothing changes.
    if (isCloud() && row.role === 'admin' && !row.pin_changed_at) {
      const expected = (process.env.SETUP_KEY ?? '').trim();
      if (!expected) {
        throw new ForbiddenException('The first login on the cloud needs a setup key. Add SETUP_KEY in Render (Environment), then try again.');
      }
      const given = Buffer.from(String(setupKey ?? '').trim());
      const want = Buffer.from(expected);
      if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
        this.recordFailedAttempt(userId);
        throw new UnauthorizedException('The setup key is missing or wrong. Copy it from Render (Environment, SETUP_KEY).');
      }
    }

    // Clear failed attempts on success
    this.db.prepare(`DELETE FROM pin_attempts WHERE user_id = ?`).run(userId);

    const payload: JwtPayload = { sub: row.id, role: row.role, name: row.name };
    const token = this.jwt.sign(payload);

    // If PIN was never changed from default, flag it
    const requirePinChange = !row.pin_changed_at;

    return { token, user: this.mapUser(row), requirePinChange };
  }

  hashPin(pin: string): Promise<string> {
    return bcrypt.hash(pin, AuthService.SALT_ROUNDS);
  }

  /**
   * Checks another person's PIN (a manager approving on this screen). Same lockout as logging in: five wrong tries and the
   * approver is locked for a few minutes, so a PIN can not be guessed from the approval window.
   */
  async verifyPin(userId: string, pin: string): Promise<void> {
    const row = this.db.prepare<[string], UserRow>('SELECT * FROM users WHERE id = ? AND is_active = 1').get(userId) as UserRow | undefined;
    if (!row) throw new UnauthorizedException('That person can not approve.');
    this.checkRateLimit(userId);
    if (!(await bcrypt.compare(String(pin), row.pin_hash))) {
      this.recordFailedAttempt(userId);
      throw new UnauthorizedException('Wrong PIN for the approver.');
    }
    this.db.prepare(`DELETE FROM pin_attempts WHERE user_id = ?`).run(userId);
  }

  async createUser(name: string, role: UserRole, pin: string): Promise<User> {
    const hash = await bcrypt.hash(pin, AuthService.SALT_ROUNDS);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO users(id, name, role, pin_hash, created_at, updated_at, device_id)
         VALUES(?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, name, role, hash, now, now, this.db.deviceId);

    this.logger.log(`Created user ${name} (${role})`);
    return this.getUser(id)!;
  }

  async updatePin(userId: string, newPin: string): Promise<void> {
    const hash = await bcrypt.hash(newPin, AuthService.SALT_ROUNDS);
    const now = new Date().toISOString();
    this.db
      .prepare(`UPDATE users SET pin_hash = ?, pin_changed_at = ?, updated_at = ? WHERE id = ?`)
      .run(hash, now, now, userId);
    // Clear any lockout
    this.db.prepare(`DELETE FROM pin_attempts WHERE user_id = ?`).run(userId);
  }

  listUsers(): Pick<User, 'id' | 'name' | 'role' | 'isActive' | 'createdAt'>[] {
    return (this.db.prepare<[], UserRow>('SELECT * FROM users ORDER BY role, name').all() as UserRow[]).map(
      (r) => ({ id: r.id, name: r.name, role: r.role, isActive: Boolean(r.is_active), createdAt: r.created_at }),
    );
  }

  getUser(id: string): User | null {
    const row = this.db
      .prepare<[string], UserRow>('SELECT * FROM users WHERE id = ?')
      .get(id) as UserRow | undefined;
    return row ? this.mapUser(row) : null;
  }

  deactivateUser(userId: string): void {
    this.db
      .prepare(`UPDATE users SET is_active = 0, updated_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), userId);
  }

  ensureDefaultAdmin(): void {
    const count = (
      this.db.prepare<[], { n: number }>("SELECT COUNT(*) n FROM users WHERE role='admin'").get() as { n: number }
    ).n;
    if (count === 0) {
      this.createUser('Admin', 'admin', '0000').catch(() => {/* ok */});
      this.logger.warn('No admin found — created default Admin with PIN 0000. CHANGE IT NOW.');
    }
  }

  // ─── Rate-limiting ────────────────────────────────────────────────────────

  private checkRateLimit(userId: string): void {
    const row = this.db
      .prepare<[string], { attempts: number; locked_until: string | null }>(
        'SELECT attempts, locked_until FROM pin_attempts WHERE user_id = ?',
      )
      .get(userId) as { attempts: number; locked_until: string | null } | undefined;

    if (!row) return;

    if (row.locked_until && new Date(row.locked_until) > new Date()) {
      const secsLeft = Math.ceil((new Date(row.locked_until).getTime() - Date.now()) / 1000);
      throw new ForbiddenException(`Too many failed attempts. Try again in ${secsLeft}s.`);
    }

    if (row.attempts >= MAX_ATTEMPTS) {
      const lockedUntil = new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000).toISOString();
      this.db.prepare(`UPDATE pin_attempts SET locked_until = ? WHERE user_id = ?`).run(lockedUntil, userId);
      throw new ForbiddenException(`Too many failed attempts. Locked for ${LOCKOUT_MINUTES} minutes.`);
    }
  }

  private recordFailedAttempt(userId: string): void {
    const existing = this.db
      .prepare<[string], { attempts: number }>('SELECT attempts FROM pin_attempts WHERE user_id = ?')
      .get(userId) as { attempts: number } | undefined;

    if (existing) {
      this.db.prepare(`UPDATE pin_attempts SET attempts = attempts + 1 WHERE user_id = ?`).run(userId);
    } else {
      this.db.prepare(`INSERT INTO pin_attempts(user_id, attempts) VALUES(?, 1)`).run(userId);
    }
  }

  private mapUser(row: UserRow): User {
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      isActive: Boolean(row.is_active),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
