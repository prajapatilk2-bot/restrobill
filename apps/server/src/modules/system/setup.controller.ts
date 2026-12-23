import { Controller, Get } from '@nestjs/common';
import * as os from 'os';
import * as QRCode from 'qrcode';
import { DatabaseService } from '../../database/database.service';
import { SettingsService } from '../settings/settings.service';
import { appVersion, isInstalled } from '../../version';
import { isCloud } from '../../cloud/role';
import { PermissionsService } from '../access/permissions.service';

/** Public (no login): what the first-run wizard and the "share with staff" page need. Nothing secret. */
@Controller('api/setup')
export class SetupController {
  constructor(
    private readonly db: DatabaseService,
    private readonly settings: SettingsService,
    private readonly perms: PermissionsService,
  ) {}

  private lanAddresses(): string[] {
    const out: string[] = [];
    for (const list of Object.values(os.networkInterfaces())) {
      for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
    }
    return out;
  }

  @Get('info')
  async info() {
    const port = Number.parseInt(process.env.PORT ?? '3000', 10);
    const ips = this.lanAddresses();
    const host = ips[0] ?? '127.0.0.1';
    const base = `http://${host}:${port}`;
    // the default PIN of an administrator was never changed → the wizard must force a new one
    const needsSetup = !!this.db.raw.prepare("SELECT 1 FROM users WHERE role='admin' AND is_active=1 AND pin_changed_at IS NULL").get();
    const waiterUrl = `${base}/waiter`;
    return {
      version: appVersion(),
      role: isCloud() ? 'cloud' : 'local',
      installed: isInstalled(),
      needsSetup,
      // the login screen shows a "Setup key" box (cloud only, until the default PIN is replaced)
      setupKeyRequired: isCloud() && needsSetup,
      pinLength: this.perms.security().pinLength,
      restaurantName: this.settings.get().restaurantName,
      port,
      addresses: ips,
      urls: { admin: `${base}/admin`, pos: `${base}/pos`, waiter: waiterUrl, kitchen: `${base}/kitchen` },
      waiterQr: await QRCode.toDataURL(waiterUrl, { errorCorrectionLevel: 'M', width: 320, margin: 2 }),
    };
  }
}
