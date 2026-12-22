import { Perm, PermGuard } from '../access/perm.guard';
import { Controller, Get, Patch, Body, UseGuards } from '@nestjs/common';
import { SettingsService } from './settings.service';
import { JwtAuthGuard } from '../auth/guards';
import type { RestaurantSettings } from '@restrobill/shared';

@Controller('api/settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  get(): RestaurantSettings {
    return this.settings.get();
  }

  @Patch()
  @UseGuards(PermGuard) @Perm('settings.general')
  update(@Body() body: Partial<RestaurantSettings>): RestaurantSettings {
    return this.settings.update(body);
  }
}
