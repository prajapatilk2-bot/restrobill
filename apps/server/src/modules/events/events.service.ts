import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { DomainEvent, DomainEventName } from '@restrobill/shared';
import { DatabaseService } from '../../database/database.service';
import * as crypto from 'crypto';

@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);

  constructor(
    private readonly emitter: EventEmitter2,
    private readonly db: DatabaseService,
  ) {}

  /**
   * Emit a domain event AND persist it to the outbox in the SAME transaction.
   * Call this inside a db.transaction() when possible.
   */
  emit<T>(name: DomainEventName, payload: T): void {
    const event: DomainEvent<T> = {
      name,
      deviceId: this.db.deviceId,
      occurredAt: new Date().toISOString(),
      payload,
    };

    // Persist to outbox (for future cloud sync)
    try {
      this.db
        .prepare(
          `INSERT INTO outbox(id, event_name, payload, device_id, occurred_at)
           VALUES(?, ?, ?, ?, ?)`,
        )
        .run(
          crypto.randomUUID(),
          name,
          JSON.stringify(payload),
          event.deviceId,
          event.occurredAt,
        );
    } catch (err) {
      this.logger.error(`Failed to persist outbox event: ${name}`, err);
    }

    // Emit in-process
    this.emitter.emit(name, event);
    this.logger.debug(`Event: ${name}`);
  }

  on<T>(name: DomainEventName, handler: (event: DomainEvent<T>) => void): void {
    this.emitter.on(name, handler);
  }
}
