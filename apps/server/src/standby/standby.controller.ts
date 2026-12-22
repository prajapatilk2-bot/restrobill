import { Perm, PermGuard } from '../modules/access/perm.guard';
import { BadRequestException, Body, Controller, Get, NotFoundException, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../modules/auth/guards';
import { isCloud } from '../cloud/role';
import { AgentService, type AgentStatus } from './agent.service';
import { StandbyService, type StandbyStatus } from './standby.service';

/** Admin screen of the shop PC: pair it with the cloud, see how the copy is doing, pause it. (The cloud answers 404 here.) */
@Controller('api/standby-pc')
@UseGuards(PermGuard)
@Perm('settings.cloud')
export class StandbyPcController {
  constructor(
    private readonly standby: StandbyService,
    private readonly agent: AgentService,
  ) {}

  private pcOnly(): void {
    if (isCloud()) throw new NotFoundException();
  }

  @Get()
  status(): { standby: StandbyStatus; agent: AgentStatus } {
    this.pcOnly();
    return { standby: this.standby.status(), agent: this.agent.status() };
  }

  @Post('pair')
  async pair(
    @Body() body: { cloudUrl?: string; code?: string; secret?: string; label?: string; confirmReplace?: boolean },
  ): Promise<{ standby: StandbyStatus; agent: AgentStatus }> {
    this.pcOnly();
    if (!body?.cloudUrl || !body?.code) throw new BadRequestException('Type the cloud address and the pairing code.');
    const standby = await this.standby.pair({
      cloudUrl: body.cloudUrl, code: body.code, pepper: body.secret ?? '', label: body.label, confirmReplace: body.confirmReplace === true,
    });
    return { standby, agent: this.agent.status() };
  }

  @Post('unpair')
  unpair(): { standby: StandbyStatus; agent: AgentStatus } {
    this.pcOnly();
    return { standby: this.standby.unpair(), agent: this.agent.status() };
  }

  @Post('pause')
  pause(@Body() body: { paused?: boolean }): { standby: StandbyStatus; agent: AgentStatus } {
    this.pcOnly();
    return { standby: this.standby.setPaused(body?.paused === true), agent: this.agent.status() };
  }

  @Post('agent')
  setAgent(@Body() body: { enabled?: boolean }): { standby: StandbyStatus; agent: AgentStatus } {
    this.pcOnly();
    this.agent.setEnabled(body?.enabled !== false);
    return { standby: this.standby.status(), agent: this.agent.status() };
  }

  @Post('sync-now')
  async syncNow(): Promise<{ applied: number; standby: StandbyStatus }> {
    this.pcOnly();
    const r = await this.standby.pullOnce();
    return { applied: r.applied, standby: this.standby.status() };
  }
}
