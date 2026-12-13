import { Module } from '@nestjs/common';
import { RealtimeGateway } from './realtime.gateway';
import { EventsModule } from '../events/events.module';

@Module({
  imports: [EventsModule],
  providers: [RealtimeGateway],
})
export class RealtimeModule {}
