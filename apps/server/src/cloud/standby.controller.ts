import { Perm, PermGuard } from '../modules/access/perm.guard';
import {
  BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../modules/auth/guards';
import { SafeStoreService } from './safe-store';
import { DeviceGuard, type DeviceRequest } from './device.guard';
import { openPinHash } from './pin-vault';
import { CLOUD_ONLY_TYPES } from './entities';

const PAGE = 500;
const PAIR_TRIES = 10;
const PAIR_WINDOW_MS = 10 * 60_000;

/**
 * The cloud's side of "the shop PC keeps a standby copy".
 *
 *   owner (Admin, on the cloud):  makes a pairing code, sees the PCs, removes one
 *   shop PC:                      trades the code for its own token, then PULLS changes over an outgoing HTTPS call
 *                                 (no router changes in the shop)
 */
@Controller('api/standby')
export class StandbyController {
  private readonly tries = new Map<string, number[]>();

  constructor(
    private readonly store: SafeStoreService,
    private readonly guard: DeviceGuard,
  ) {}

  private cloudOnly(): void {
    if (!this.store.enabled) throw new NotFoundException();
  }

  // ─── owner ─────────────────────────────────────────────────────────────────

  @Post('pairing-codes')
  @UseGuards(PermGuard) @Perm('settings.cloud')
  async makeCode(): Promise<{ code: string; expiresAt: string }> {
    this.cloudOnly();
    return this.store.createPairingCode();
  }

  @Get('devices')
  @UseGuards(PermGuard) @Perm('settings.cloud')
  async devices(): Promise<unknown> {
    this.cloudOnly();
    return this.store.listDevices();
  }

  @Delete('devices/:id')
  @UseGuards(PermGuard) @Perm('settings.cloud')
  async revoke(@Param('id') id: string): Promise<{ ok: boolean }> {
    this.cloudOnly();
    const ok = await this.store.revokeDevice(id);
    this.guard.forgetAll();
    if (!ok) throw new NotFoundException('No such PC (or it was already removed).');
    return { ok: true };
  }

  // ─── the shop PC ───────────────────────────────────────────────────────────

  @Post('pair')
  @HttpCode(200)
  async pair(
    @Body() body: { code?: string; label?: string },
    @Req() req: { ip?: string },
  ): Promise<{ token: string; deviceRef: string; restaurantId: string; check: string | null }> {
    this.cloudOnly();
    const who = req.ip ?? 'unknown';
    const now = Date.now();
    const recent = (this.tries.get(who) ?? []).filter((t) => now - t < PAIR_WINDOW_MS);
    if (recent.length >= PAIR_TRIES) {
      throw new BadRequestException('Too many tries. Wait a few minutes, then ask the owner for a new code.');
    }
    recent.push(now);
    this.tries.set(who, recent);

    const code = String(body?.code ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/.test(code)) throw new BadRequestException('That code does not look right. It is 8 letters and numbers, like K7QM-4XPD.');
    const normalized = code.includes('-') ? code : `${code.slice(0, 4)}-${code.slice(4)}`;
    const r = await this.store.redeemPairingCode(normalized, String(body?.label ?? 'Shop PC'));
    if (!r) throw new BadRequestException('That code is wrong, already used, or older than 15 minutes. Ask the owner for a new one.');
    // One sealed staff PIN as a sample: the PC opens it with the secret typed there, to prove the secret is right.
    const sample = (await this.store.readPinVerifiers())[0]?.sealed ?? null;
    return { token: r.token, deviceRef: r.deviceRef, restaurantId: this.store.config.restaurantId, check: sample };
  }

  /**
   * What changed since change number `after`. Also carries the staff PINs (still sealed with PIN_PEPPER) when they have
   * changed since `pinsAfter`; the PC opens them with the same secret, typed once on the PC.
   */
  @Get('changes')
  @UseGuards(DeviceGuard)
  async changes(
    @Query('after') afterQ: string,
    @Query('pinsAfter') pinsAfterQ: string,
    @Req() req: DeviceRequest,
  ): Promise<unknown> {
    const after = Math.max(0, parseInt(afterQ ?? '0', 10) || 0);
    const pinsAfter = Math.max(0, parseInt(pinsAfterQ ?? '0', 10) || 0);
    const feed = await this.store.readChanges(after, PAGE, [...CLOUD_ONLY_TYPES]);
    const version = await this.store.pinsVersion();
    let pins: { version: number; items: { userId: string; sealed: string }[] } | null = null;
    if (version > pinsAfter) pins = { version, items: await this.store.readPinVerifiers() };
    await this.store.noteDeviceProgress(req.device!.id, feed.lastSeq);
    return { ...feed, pins, serverTime: new Date().toISOString() };
  }

  /** The PC asks only "is the cloud alive?" (keeps a sleeping free plan warm during opening hours). */
  @Get('ping')
  @UseGuards(DeviceGuard)
  ping(): { ok: true; time: string } {
    return { ok: true, time: new Date().toISOString() };
  }
}

// A sealed PIN is only ever opened on the PC; this export keeps the format check next to the controller for tests.
export const _openPinHashForTests = openPinHash;
