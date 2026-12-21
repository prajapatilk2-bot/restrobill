import { Controller, Get } from '@nestjs/common';
import { isCloud } from '../cloud/role';
import { StandbyService } from './standby.service';

/**
 * Public and harmless: a screen running on the shop PC asks this to know whether it is in emergency mode and whether it
 * may go back to the cloud (the cloud answers AND everything done here has been handed back). No secrets in the answer.
 */
@Controller('api/failover')
export class LocalStatusController {
  constructor(private readonly standby: StandbyService) {}

  @Get('local')
  local(): { role: 'cloud' | 'local'; paired: boolean; cloudUrl: string | null; cloudReachable: boolean; pendingUpload: number; lastOkAt: string | null } {
    if (isCloud()) return { role: 'cloud', paired: false, cloudUrl: null, cloudReachable: true, pendingUpload: 0, lastOkAt: null };
    const s = this.standby.status();
    const fresh = !!s.lastOkAt && Date.now() - Date.parse(s.lastOkAt) < 30_000;
    return {
      role: 'local', paired: s.paired, cloudUrl: s.paired ? s.cloudUrl : null,
      cloudReachable: s.paired && !s.downSince && fresh, pendingUpload: s.pendingUpload, lastOkAt: s.lastOkAt,
    };
  }
}
