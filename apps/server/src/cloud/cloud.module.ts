import { Global, Module, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { DatabaseModule } from '../database/database.module';
import { SafeStoreService } from './safe-store';
import { CloudFlushService } from './flush.service';
import { CloudRebuildService } from './rebuild.service';
import { DurabilityInterceptor } from './durability.interceptor';
import { readCloudConfig } from './role';

/**
 * Cloud-primary wiring. On the billing PC every piece here is inert: the
 * interceptor returns immediately, the flush does nothing and no PostgreSQL
 * connection is ever opened.
 */
@Global()
@Module({
  imports: [DatabaseModule],
  providers: [
    { provide: SafeStoreService, useFactory: (): SafeStoreService => new SafeStoreService(readCloudConfig()) },
    CloudFlushService,
    CloudRebuildService,
    { provide: APP_INTERCEPTOR, useClass: DurabilityInterceptor },
  ],
  exports: [SafeStoreService, CloudFlushService, CloudRebuildService],
})
export class CloudModule implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Cloud');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: SafeStoreService,
    private readonly rebuild: CloudRebuildService,
    private readonly flush: CloudFlushService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.store.enabled) return;

    // A cloud that cannot reach its safe store must not come up and start
    // taking orders it has no way to keep.
    await this.store.ensureSchema();
    await this.rebuild.rebuild();

    // Safety net: a change that was left behind by a failed request (the user
    // saw "not saved") is retried, so it becomes durable as soon as PostgreSQL
    // is reachable again instead of waiting for the next write.
    this.timer = setInterval(() => {
      void this.flush.flushNow().catch((e: Error) => {
        this.logger.warn(`Still cannot reach the safe store: ${e.message}`);
      });
    }, 15_000);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
