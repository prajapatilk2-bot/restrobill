import { Perm, PermGuard } from '../modules/access/perm.guard';
import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../modules/auth/guards';
import { AgentQueueService, type AgentKind, type LeasedJob } from './agent-queue.service';
import { DeviceGuard, type DeviceRequest } from './device.guard';
import { SafeStoreService } from './safe-store';

const KINDS: AgentKind[] = ['print', 'whatsapp'];

function kindOf(v: string): AgentKind {
  if (!KINDS.includes(v as AgentKind)) throw new BadRequestException('Unknown kind of job.');
  return v as AgentKind;
}

/** What the agent on the shop PC calls. Every POST here is answered only after PostgreSQL has the change. */
@Controller('api/agent')
export class AgentController {
  constructor(
    private readonly queue: AgentQueueService,
    private readonly store: SafeStoreService,
  ) {}

  @Post('lease')
  @HttpCode(200)
  @UseGuards(DeviceGuard)
  lease(@Body() body: { kinds?: string[] }, @Req() req: DeviceRequest): { job: LeasedJob | null } {
    const kinds = (body?.kinds?.length ? body.kinds : KINDS).map(kindOf);
    return { job: this.queue.lease(req.device!.id, kinds) };
  }

  /** "I am about to send this." Do NOT send unless this answers 200. */
  @Post('jobs/:kind/:id/start')
  @HttpCode(200)
  @UseGuards(DeviceGuard)
  start(@Param('kind') kind: string, @Param('id') id: string, @Req() req: DeviceRequest): { ok: true } {
    this.queue.start(kindOf(kind), id, req.device!.id);
    return { ok: true };
  }

  @Post('jobs/:kind/:id/done')
  @HttpCode(200)
  @UseGuards(DeviceGuard)
  done(@Param('kind') kind: string, @Param('id') id: string, @Req() req: DeviceRequest): { ok: true } {
    this.queue.done(kindOf(kind), id, req.device!.id);
    return { ok: true };
  }

  @Post('jobs/:kind/:id/failed')
  @HttpCode(200)
  @UseGuards(DeviceGuard)
  failed(
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Body() body: { reason?: string; maybeSent?: boolean },
    @Req() req: DeviceRequest,
  ): { ok: true } {
    this.queue.failed(kindOf(kind), id, req.device!.id, String(body?.reason ?? 'The shop PC could not do it.'), body?.maybeSent === true);
    return { ok: true };
  }

  // ─── owner: the numbers behind the red banner ──────────────────────────────

  @Get('summary')
  @UseGuards(PermGuard) @Perm('print.queue')
  async summary(): Promise<unknown> {
    if (!this.store.enabled) throw new NotFoundException();
    const devices = (await this.store.listDevices()).filter((d) => !d.revoked);
    const lastSeen = devices.map((d) => d.lastSeenAt).filter(Boolean).sort().pop() ?? null;
    return { ...this.queue.summary(), devices: devices.length, agentLastSeenAt: lastSeen };
  }
}
