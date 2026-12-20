import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Observable, from } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { CloudFlushService } from './flush.service';
import { SafeStoreService } from './safe-store';

/** Requests that only read; they never need to wait for PostgreSQL. */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * "Nothing is reported as saved until Neon has it."
 *
 * On the cloud, every request that changes something is held until the change
 * is durable in PostgreSQL. A cashier must never be shown "saved" for
 * something that only exists in a container that can be replaced at any
 * moment.
 *
 * The exact guarantee, because the difference matters:
 *   - 2xx answer  -> PostgreSQL definitely has the change.
 *   - 503 answer  -> PostgreSQL has NOT confirmed it. The change may still sit
 *                    in this container's working copy, where it is retried in
 *                    the background; if the container is replaced first, it is
 *                    gone. Either way it is not confirmed, so the screen must
 *                    not call it saved.
 *
 * That is why every order carries an idempotency key: retrying the same
 * request after a 503 can never create a second order.
 *
 * On the billing PC this interceptor does nothing at all.
 */
@Injectable()
export class DurabilityInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Durability');

  constructor(
    private readonly flush: CloudFlushService,
    private readonly store: SafeStoreService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (!this.store.enabled) return next.handle();

    const req = context.switchToHttp().getRequest<{ method?: string; url?: string }>();
    const method = (req?.method ?? 'GET').toUpperCase();
    if (READ_METHODS.has(method)) return next.handle();

    return next.handle().pipe(
      switchMap((body) =>
        from(
          (async () => {
            try {
              await this.flush.flushNow();
              return body;
            } catch (e) {
              const reason = (e as Error).message;
              this.logger.error(`NOT saved to the safe store (${method} ${req?.url ?? ''}): ${reason}`);
              throw new ServiceUnavailableException({
                error: 'not_saved',
                message:
                  'The cloud database did not confirm this change, so it is NOT saved. ' +
                  'Check the internet connection and try again - sending the same thing ' +
                  'again cannot create it twice.',
                detail: reason,
              });
            }
          })(),
        ),
      ),
    );
  }
}
