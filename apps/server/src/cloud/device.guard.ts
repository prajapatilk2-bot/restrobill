import { CanActivate, ExecutionContext, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { SafeStoreService } from './safe-store';

export interface DeviceRequest {
  headers: Record<string, string | string[] | undefined>;
  device?: { id: string; label: string };
}

const CACHE_MS = 30_000;

/**
 * Lets a paired shop PC in. The token is shown to the PC once at pairing; only its hash is stored, and the owner can
 * revoke it at any time (it stops working within ~30 seconds - answers are remembered that long so a polling agent
 * does not wake the database every two seconds).
 */
@Injectable()
export class DeviceGuard implements CanActivate {
  // One cache for every instance: Nest makes a separate guard object for each route that names it, and removing a PC
  // must clear what ALL of them remember.
  private static readonly cache = new Map<string, { device: { id: string; label: string }; until: number }>();

  constructor(private readonly store: SafeStoreService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (!this.store.enabled) throw new NotFoundException();
    const req = ctx.switchToHttp().getRequest<DeviceRequest>();
    const auth = String(req.headers['authorization'] ?? '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token) throw new UnauthorizedException('This PC is not paired with the cloud.');

    const hit = DeviceGuard.cache.get(token);
    if (hit && hit.until > Date.now()) { req.device = hit.device; return true; }

    const device = await this.store.authDevice(token);
    if (!device) {
      DeviceGuard.cache.delete(token);
      throw new UnauthorizedException('This PC is not paired with the cloud (or the owner removed it).');
    }
    DeviceGuard.cache.set(token, { device, until: Date.now() + CACHE_MS });
    req.device = device;
    return true;
  }

  forgetAll(): void { DeviceGuard.cache.clear(); }
}
