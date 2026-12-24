import {
  Controller, Post, Param, Body, BadRequestException, NotFoundException, Req,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { AggregatorService } from './aggregator.service';
import type { AggregatorChannelType } from '@restrobill/shared';

/**
 * Webhook endpoints for aggregator channels (Swiggy / Zomato).
 * These are public endpoints called by the aggregator platforms.
 * Channel signature verification is performed where the channel supports it;
 * unsupported signature formats are not invented.
 */
@Controller('api/webhooks/aggregator')
export class AggregatorWebhookController {
  constructor(private readonly agg: AggregatorService) {}

  @Post(':channel/order')
  async receiveOrder(
    @Param('channel') channel: AggregatorChannelType,
    @Body() body: any,
    @Req() req: Request,
  ) {
    // Verify channel exists and is active
    const ch = this.agg.getChannelByChannel(channel);
    if (!ch) throw new NotFoundException(`Aggregator channel ${channel} is not configured or inactive`);

    // Channel signature verification (where supported by the channel)
    const headers = req.headers as any;
    const signature = headers['x-signature']
      || headers['x-swiggy-signature']
      || headers['x-zomato-signature']
      || (body?.headers?.['x-signature'])
      || (body?.headers?.['x-swiggy-signature'])
      || (body?.headers?.['x-zomato-signature']);
    if (signature) {
      const expected = crypto.createHmac('sha256', ch.api_secret).update(JSON.stringify(body ?? {})).digest('hex');
      if (signature !== expected) throw new BadRequestException('Invalid channel signature');
    }

    return this.agg.ingestOrder(channel, body ?? {});
  }
}
