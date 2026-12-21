import {
  BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard, Roles, RolesGuard } from '../modules/auth/guards';
import { SafeStoreService } from './safe-store';
import { DeviceGuard, type DeviceRequest } from './device.guard';
import { UploadService, type UploadDoc } from './upload.service';
import { isCloud } from './role';

const MAX_DOCS = 500;

/**
 * Stage D on the cloud: the shop PC hands back what it did during an emergency, the owner settles anything that
 * differs, and the screens find out where to go when the cloud is out of reach.
 */
@Controller('api')
export class FailoverController {
  constructor(
    private readonly store: SafeStoreService,
    private readonly upload: UploadService,
  ) {}

  /** Tiny and fast, for the screens' health watch. Works on both sides; says which side it is. */
  @Get('healthz')
  healthz(): { ok: true; role: 'cloud' | 'local'; time: string } {
    return { ok: true, role: isCloud() ? 'cloud' : 'local', time: new Date().toISOString() };
  }

  /** Public: where screens go in an emergency (only an address on the shop's own network, nothing secret). */
  @Get('failover/target')
  async target(): Promise<{ localUrl: string | null; failAfterSec: number; healthySec: number }> {
    const failAfterSec = parseInt(process.env.FAILOVER_AFTER_SEC ?? '', 10) || 15;
    const healthySec = parseInt(process.env.FAILOVER_HEALTHY_SEC ?? '', 10) || 60;
    if (!this.store.enabled) return { localUrl: null, failAfterSec, healthySec };
    const set = await this.store.kvGet('local_url');
    const reported = set ?? (await this.store.kvGet('local_url_reported'));
    return { localUrl: reported, failAfterSec, healthySec };
  }

  // ─── the shop PC ───────────────────────────────────────────────────────────

  @Post('standby/upload')
  @HttpCode(200)
  @UseGuards(DeviceGuard)
  async receive(@Body() body: { docs?: UploadDoc[] }, @Req() req: DeviceRequest): Promise<unknown> {
    const docs = Array.isArray(body?.docs) ? body.docs : [];
    if (docs.length > MAX_DOCS) throw new BadRequestException(`Send at most ${MAX_DOCS} records at a time.`);
    for (const d of docs) {
      if (!d || typeof d.type !== 'string' || typeof d.id !== 'string') throw new BadRequestException('Every record needs a type and an id.');
    }
    // Answered only after PostgreSQL has every change (the durability interceptor), so a PC that gets 200 may forget them.
    return this.upload.apply(req.device!.id, docs);
  }

  /** The PC says where the screens can reach it, and reports how long it could not reach the cloud. */
  @Post('standby/hello')
  @HttpCode(200)
  @UseGuards(DeviceGuard)
  async hello(@Body() body: { localUrl?: string; episodes?: { startedAt: string; endedAt: string; seconds: number }[] }, @Req() req: DeviceRequest): Promise<{ ok: true }> {
    const u = String(body?.localUrl ?? '');
    if (/^http:\/\/[0-9.]+(:\d+)?$/.test(u) || /^http:\/\/[a-z0-9-]+(\.local)?(:\d+)?$/i.test(u)) await this.store.kvSet('local_url_reported', u);
    const eps = Array.isArray(body?.episodes) ? body.episodes.slice(0, 100) : [];
    if (eps.length) await this.store.addEpisodes(req.device!.id, eps);
    return { ok: true };
  }

  // ─── the owner ─────────────────────────────────────────────────────────────

  @Get('failover/settings')
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('admin')
  async settings(): Promise<{ localUrl: string | null; reportedUrl: string | null }> {
    this.cloudOnly();
    return { localUrl: await this.store.kvGet('local_url'), reportedUrl: await this.store.kvGet('local_url_reported') };
  }

  @Post('failover/settings')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('admin')
  async setSettings(@Body() body: { localUrl?: string }): Promise<{ localUrl: string | null; reportedUrl: string | null }> {
    this.cloudOnly();
    const u = String(body?.localUrl ?? '').trim();
    if (u && !/^http:\/\/[^/\s]+$/i.test(u)) throw new BadRequestException('Type the shop PC address like http://192.168.1.20:3000');
    await this.store.kvSet('local_url', u);
    return this.settings();
  }

  @Get('conflicts')
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('admin')
  async conflicts(@Query('all') all?: string): Promise<unknown> {
    this.cloudOnly();
    return this.store.listConflicts(all === '1' ? 'all' : 'open');
  }

  @Get('conflicts/count')
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('admin', 'cashier')
  async conflictCount(): Promise<{ open: number }> {
    if (!this.store.enabled) return { open: 0 };
    return { open: await this.store.openConflictCount() };
  }

  /** "Use the shop PC's version" / "Keep the cloud's version". */
  @Post('conflicts/:id/resolve')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('admin')
  async resolve(@Param('id') id: string, @Body() body: { choice?: 'pc' | 'cloud' }): Promise<{ ok: true }> {
    this.cloudOnly();
    const c = await this.store.getConflict(id);
    if (!c) throw new NotFoundException('No such conflict.');
    if (c.status !== 'open') return { ok: true };
    if (body?.choice === 'pc') {
      if (!c.pcDoc) throw new BadRequestException('There is no shop PC version to use.');
      if (['order', 'kot', 'bill', 'payment'].includes(c.entityType)) {
        throw new BadRequestException('Orders, tickets, bills and payments are never overwritten. Look at both and correct it with a new bill or a void.');
      }
      try { this.upload.useVersion(c.entityType, c.entityId, c.pcDoc); } catch (e) { throw new BadRequestException((e as Error).message); }
      await this.store.resolveConflict(id, 'used_pc');
    } else {
      await this.store.resolveConflict(id, 'kept_cloud');
    }
    return { ok: true };
  }

  /** Numbers for the "Free or paid?" page: how often and how long the shop PC could not reach the cloud. */
  @Get('failover/stats')
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('admin')
  async stats(): Promise<unknown> {
    this.cloudOnly();
    return { last7: await this.store.episodeStats(7), last30: await this.store.episodeStats(30) };
  }

  private cloudOnly(): void {
    if (!this.store.enabled) throw new NotFoundException();
  }
}
