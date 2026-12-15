import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayInit,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Server, WebSocket } from 'ws';
import { Logger, Injectable, OnModuleInit } from '@nestjs/common';
import { EventsService } from '../events/events.service';
import type { DomainEventName } from '@restrobill/shared';

// All events that the browser clients need to know about
const BROADCAST_EVENTS: DomainEventName[] = [
  'order.placed',
  'order.item_added',
  'order.item_cancelled',
  'order.completed',
  'kot.created',
  'kot.ready',
  'print_job.queued',
  'print_job.done',
  'print_job.failed',
  'bill.finalized',
  'bill.voided',
  'payment.confirmed',
  'table.status_changed',
  'menu.item_updated',
  'whatsapp.sent',
];

@Injectable()
@WebSocketGateway({ path: '/ws' })
export class RealtimeGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleInit
{
  private readonly logger = new Logger(RealtimeGateway.name);

  @WebSocketServer()
  private server!: Server;

  constructor(private readonly events: EventsService) {}

  onModuleInit(): void {
    // Wire all domain events to WebSocket broadcast
    for (const name of BROADCAST_EVENTS) {
      this.events.on(name, (event) => this.broadcast(name, event));
    }
  }

  afterInit(_server: Server): void {
    this.logger.log('WebSocket gateway ready at /ws');
  }

  handleConnection(client: WebSocket): void {
    this.logger.debug(`WS client connected (total: ${this.server.clients.size})`);
    // Send a welcome ping so the client knows the connection is live
    this.sendToClient(client, 'connected', { time: new Date().toISOString() });
  }

  handleDisconnect(_client: WebSocket): void {
    this.logger.debug(`WS client disconnected (remaining: ${this.server.clients.size})`);
  }

  private broadcast(event: string, data: unknown): void {
    const msg = JSON.stringify({ event, data });
    if (!this.server) return;
    this.server.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(msg);
      }
    });
  }

  private sendToClient(client: WebSocket, event: string, data: unknown): void {
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({ event, data }));
    }
  }
}
