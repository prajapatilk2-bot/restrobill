import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { DatabaseService } from '../../database/database.service';
import type { User, UserRole } from '@restrobill/shared';

export interface JwtPayload {
  sub: string; // userId
  role: UserRole;
  name: string;
}

export interface UserRow {
  id: string;
  name: string;
  role: UserRole;
  pin_hash: string;
  is_active: number;
  created_at: string;
  updated_at: string;
  device_id: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private static readonly SALT_ROUNDS = 10;

  constructor(
    private readonly db: DatabaseService,
    private readonly jwt: JwtService,
  ) {}

  async login(userId: string, pin: string): Promise<{ token: string; user: User }> {
    const row = this.db
      .prepare<[string], UserRow>('SELECT * FROM users WHERE id = ? AND is_active = 1')
      .get(userId) as UserRow | undefined;

    if (!row) throw new UnauthorizedException('User not found or inactive');

    const match = await bcrypt.compare(pin, row.pin_hash);
    if (!match) throw new UnauthorizedException('Incorrect PIN');

    const payload: JwtPayload = { sub: row.id, role: row.role, name: row.name };
    const token = this.jwt.sign(payload);

    return { token, user: this.mapUser(row) };
  }

  async createUser(
    name: string,
    role: UserRole,
    pin: string,
  ): Promise<User> {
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
    this.db
      .prepare(`UPDATE users SET pin_hash = ?, updated_at = ? WHERE id = ?`)
      .run(hash, new Date().toISOString(), userId);
  }

  listUsers(): User[] {
    return (this.db.prepare<[], UserRow>('SELECT * FROM users ORDER BY role, name').all() as UserRow[]).map(
      this.mapUser,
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
