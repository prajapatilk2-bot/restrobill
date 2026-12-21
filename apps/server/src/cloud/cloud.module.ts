import { Global, Module, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { DatabaseModule } from '../database/database.module';
import { EventsModule } from '../modules/events/events.module';
import { WhatsappModule } from '../modules/whatsapp/whatsapp.module';
import { AuthModule } from '../modules/auth/auth.module';
import { AgentQueueService } from './agent-queue.service';
import { AgentController } from './agent.controller';
import { StandbyController } from './standby.controller';
import { FailoverController } from './failover.controller';
import { UploadService } from './upload.service';
import { DeviceGuard } from './device.guard';
import { DatabaseService } from '../database/database.service';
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
  imports: [DatabaseModule, EventsModule, WhatsappModule, AuthModule],
  controllers: [StandbyController, AgentController, FailoverController],
  providers: [
    AgentQueueService,
    DeviceGuard,
    UploadService,
    { provide: SafeStoreService, useFactory: (): SafeStoreService => new SafeStoreService(readCloudConfig()) },
    CloudFlushService,
    CloudRebuildService,
    { provide: APP_INTERCEPTOR, useClass: DurabilityInterceptor },
  ],
  exports: [SafeStoreService, CloudFlushService, CloudRebuildService, AgentQueueService],
})
export class CloudModule implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Cloud');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: SafeStoreService,
    private readonly rebuild: CloudRebuildService,
    private readonly flush: CloudFlushService,
    private readonly agents: AgentQueueService,
    private readonly db: DatabaseService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.store.enabled) return;

    // A cloud that cannot reach its safe store must not come up and start
    // taking orders it has no way to keep.
    await this.store.ensureSchema();
    const rebuilt = await this.rebuild.rebuild();
    if (rebuilt.pinsReset) {
      // write the reset PINs back to PostgreSQL, sealed with the NEW PIN_PEPPER, before anybody can log in
      this.db.raw
        .prepare("INSERT INTO sync_outbox (entity, entity_id, op, origin, changed_at) SELECT 'user', id, 'upsert', 0, strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM users")
        .run();
      await this.flush.flushNow();
      this.logger.warn('Staff PINs were reset. Log in as the admin with PIN 0000 and the setup key, then set new PINs.');
    }

    // Safety net: a change that was left behind by a failed request (the user
    // saw "not saved") is retried, so it becomes durable as soon as PostgreSQL
    // is reachable again instead of waiting for the next write.
    this.timer = setInterval(() => {
      // Leases that ran out go back (nothing was sent) or become "check this one" (we cannot be sure).
      try { this.agents.sweep(); } catch (e) { this.logger.warn(`Agent sweep failed: ${(e as Error).message}`); }
      void this.flush.flushNow().catch((e: Error) => {
        this.logger.warn(`Still cannot reach the safe store: ${e.message}`);
      });
    }, parseInt(process.env.AGENT_SWEEP_MS ?? '', 10) || 15_000);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
