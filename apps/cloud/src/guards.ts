import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { DbService } from './db/db.service';
import { parseCookies, sha256 } from './security';

export interface OwnerAuth {
  ownerId: string;
  restaurantId: string;
}
export interface DeviceAuth {
  /** devices.id (the credential), not the PC's local device id */
  id: string;
  restaurantId: string;
}
export type AuthedRequest = Request & { owner?: OwnerAuth; device?: DeviceAuth };

export const SESSION_COOKIE = 'rb_session';

/** Owner web login. restaurantId always comes from the session, never from the request. */
@Injectable()
export class OwnerGuard implements CanActivate {
  constructor(private readonly db: DbService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token) throw new UnauthorizedException('Please log in');

    // Mutating calls must come from our own page: JSON only, and same Origin when sent.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (!(req.headers['content-type'] ?? '').includes('application/json')) {
        throw new ForbiddenException('JSON requests only');
      }
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) throw new ForbiddenException('Wrong origin');
    }

    const r = await this.db.query<{ owner_id: string; restaurant_id: string }>(
      `SELECT owner_id, restaurant_id FROM owner_sessions WHERE token_hash=$1 AND expires_at > now()`,
      [sha256(token)],
    );
    if (r.rows.length === 0) throw new UnauthorizedException('Session expired, please log in again');
    req.owner = { ownerId: r.rows[0].owner_id, restaurantId: r.rows[0].restaurant_id };
    return true;
  }
}

/** Billing PC credential (Bearer token). Revoked devices are refused. */
@Injectable()
export class DeviceGuard implements CanActivate {
  constructor(private readonly db: DbService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const m = /^Bearer (rbd_[A-Za-z0-9_-]{20,})$/.exec(req.headers.authorization ?? '');
    if (!m) throw new UnauthorizedException('Missing device credential');
    const r = await this.db.query<{ id: string; restaurant_id: string }>(
      `SELECT id, restaurant_id FROM devices WHERE token_hash=$1 AND revoked_at IS NULL`,
      [sha256(m[1])],
    );
    if (r.rows.length === 0) throw new UnauthorizedException('This device is not linked or was removed');
    req.device = { id: r.rows[0].id, restaurantId: r.rows[0].restaurant_id };
    return true;
  }
}
