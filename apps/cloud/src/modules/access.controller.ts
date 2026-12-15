import {
  BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Post, Req, Res,
  UnauthorizedException, HttpException, HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import { DbService } from '../db/db.service';
import { SESSION_COOKIE, type AuthedRequest } from '../guards';
import {
  RateLimiter, formatCode, hashPassword, normalizeCode, parseCookies, randomToken, safeEqual, sha256, verifyPassword,
} from '../security';

const setupLimit = new RateLimiter(5, 60 * 60_000);
const loginLimit = new RateLimiter(10, 15 * 60_000);
const redeemLimit = new RateLimiter(10, 10 * 60_000);

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const SESSION_HOURS = 12;

function ip(req: AuthedRequest): string {
  return req.ip ?? 'unknown';
}
function tooMany(): HttpException {
  return new HttpException('Too many tries. Please wait a few minutes.', HttpStatus.TOO_MANY_REQUESTS);
}

/** Health check for Render. Deliberately does NOT touch the database so it never wakes Neon. */
@Controller()
export class HealthController {
  @Get('healthz')
  health(): { ok: true } {
    return { ok: true };
  }
}

/** First-time creation of a restaurant. Protected by SETUP_KEY, which the cloud owner types into Render. */
@Controller('api/setup')
export class SetupController {
  constructor(private readonly db: DbService) {}

  @Post('restaurant')
  async create(
    @Req() req: AuthedRequest,
    @Body() body: { setupKey?: string; restaurantName?: string; username?: string; password?: string },
  ): Promise<{ restaurantId: string }> {
    const key = process.env.SETUP_KEY;
    if (!key || key.length < 16) throw new NotFoundException('Setup is switched off on this server');
    if (!setupLimit.allow(ip(req))) throw tooMany();
    if (typeof body?.setupKey !== 'string' || !safeEqual(body.setupKey, key)) {
      throw new UnauthorizedException('Setup key is wrong');
    }
    const name = (body.restaurantName ?? '').trim();
    const username = (body.username ?? '').trim();
    const password = body.password ?? '';
    if (name.length < 2 || name.length > 120) throw new BadRequestException('Restaurant name must be 2 to 120 characters');
    if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) throw new BadRequestException('Username: 3 to 40 letters, numbers, dot, dash or underscore');
    if (password.length < 10 || password.length > 200) throw new BadRequestException('Password must be at least 10 characters');

    const hash = hashPassword(password);
    return this.db.tx(async (c) => {
      const taken = await c.query('SELECT 1 FROM owner_users WHERE lower(username)=lower($1)', [username]);
      if (taken.rows.length) throw new BadRequestException('That username is already used');
      const r = await c.query<{ id: string }>('INSERT INTO restaurants(name) VALUES($1) RETURNING id', [name]);
      await c.query('INSERT INTO owner_users(restaurant_id, username, password_hash) VALUES($1,$2,$3)', [r.rows[0].id, username, hash]);
      return { restaurantId: r.rows[0].id };
    });
  }
}

/** A billing PC trades a one-time code for its own revocable credential. */
@Controller('api/pair')
export class PairController {
  constructor(private readonly db: DbService) {}

  @Post('redeem')
  @HttpCode(200)
  async redeem(
    @Req() req: AuthedRequest,
    @Body() body: { code?: string; deviceId?: string; label?: string },
  ): Promise<{ deviceToken: string; restaurantId: string; restaurantName: string }> {
    if (!redeemLimit.allow(ip(req))) throw tooMany();
    const code = normalizeCode(String(body?.code ?? ''));
    const deviceId = String(body?.deviceId ?? '').slice(0, 100);
    const label = String(body?.label ?? '').slice(0, 60);
    if (code.length !== 10 || !deviceId) throw new BadRequestException('Pairing code is not valid');

    return this.db.tx(async (c) => {
      const claim = await c.query<{ restaurant_id: string }>(
        `UPDATE pairing_codes SET used_at=now()
         WHERE code_hash=$1 AND used_at IS NULL AND expires_at > now() RETURNING restaurant_id`,
        [sha256(code)],
      );
      if (claim.rows.length === 0) throw new BadRequestException('Pairing code is wrong, already used, or expired');
      const restaurantId = claim.rows[0].restaurant_id;

      // Linking the same PC again replaces its old credential.
      await c.query(`UPDATE devices SET revoked_at=now() WHERE restaurant_id=$1 AND device_id=$2 AND revoked_at IS NULL`, [restaurantId, deviceId]);
      const token = randomToken('rbd');
      await c.query(
        `INSERT INTO devices(restaurant_id, device_id, label, token_hash) VALUES($1,$2,$3,$4)`,
        [restaurantId, deviceId, label, sha256(token)],
      );
      const rest = await c.query<{ name: string }>('SELECT name FROM restaurants WHERE id=$1', [restaurantId]);
      return { deviceToken: token, restaurantId, restaurantName: rest.rows[0].name };
    });
  }
}

/** Owner login / logout (session cookie). */
@Controller('api/owner')
export class OwnerAuthController {
  constructor(private readonly db: DbService) {}

  @Post('login')
  @HttpCode(200)
  async login(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Response,
    @Body() body: { username?: string; password?: string },
  ): Promise<{ ok: true }> {
    if (!loginLimit.allow(ip(req))) throw tooMany();
    const username = String(body?.username ?? '').trim();
    const password = String(body?.password ?? '');
    if (!username || !password || password.length > 200) throw new UnauthorizedException('Wrong username or password');

    const r = await this.db.query<{
      id: string; restaurant_id: string; password_hash: string; failed_attempts: number; locked_until: Date | null;
    }>('SELECT id, restaurant_id, password_hash, failed_attempts, locked_until FROM owner_users WHERE lower(username)=lower($1)', [username]);
    const user = r.rows[0];
    if (user?.locked_until && user.locked_until.getTime() > Date.now()) {
      throw new HttpException('This account is locked for a few minutes after too many wrong passwords.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const ok = verifyPassword(password, user ? user.password_hash : null);
    if (!user || !ok) {
      if (user) {
        const fails = user.failed_attempts + 1;
        if (fails >= MAX_FAILED_LOGINS) {
          await this.db.query(
            `UPDATE owner_users SET failed_attempts=0, locked_until=now() + make_interval(mins => $2) WHERE id=$1`,
            [user.id, LOCK_MINUTES],
          );
        } else {
          await this.db.query('UPDATE owner_users SET failed_attempts=$2 WHERE id=$1', [user.id, fails]);
        }
      }
      throw new UnauthorizedException('Wrong username or password');
    }

    const token = randomToken('rbs');
    await this.db.query('UPDATE owner_users SET failed_attempts=0, locked_until=NULL WHERE id=$1', [user.id]);
    await this.db.query(
      `INSERT INTO owner_sessions(token_hash, owner_id, restaurant_id, expires_at) VALUES($1,$2,$3, now() + make_interval(hours => $4))`,
      [sha256(token), user.id, user.restaurant_id, SESSION_HOURS],
    );
    await this.db.query(`DELETE FROM owner_sessions WHERE expires_at < now()`);
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true, sameSite: 'strict', secure: secure && process.env.COOKIE_INSECURE !== '1',
      maxAge: SESSION_HOURS * 3600_000, path: '/',
    });
    return { ok: true };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response): Promise<{ ok: true }> {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (token) await this.db.query('DELETE FROM owner_sessions WHERE token_hash=$1', [sha256(token)]);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  }
}

export { formatCode };
