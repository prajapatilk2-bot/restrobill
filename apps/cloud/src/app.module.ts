import { Module } from '@nestjs/common';
import { DbService } from './db/db.service';
import { DeviceGuard, OwnerGuard } from './guards';
import { HealthController, OwnerAuthController, PairController, SetupController } from './modules/access.controller';
import { OwnerController } from './modules/owner.controller';
import { SyncController } from './modules/sync.controller';

@Module({
  controllers: [HealthController, SetupController, PairController, OwnerAuthController, OwnerController, SyncController],
  providers: [DbService, OwnerGuard, DeviceGuard],
})
export class AppModule {}
