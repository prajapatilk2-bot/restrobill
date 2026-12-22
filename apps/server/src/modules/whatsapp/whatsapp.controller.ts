import { Perm, PermGuard } from '../access/perm.guard';
import { Controller, Get, Post, Body, Query, UseGuards } from '@nestjs/common';
import { WhatsappService } from './whatsapp.service';
import { JwtAuthGuard } from '../auth/guards';

@Controller('api/whatsapp')
@UseGuards(JwtAuthGuard)
export class WhatsappController {
  constructor(private readonly wa: WhatsappService) {}

  @Get('status')
  status() {
    return { connected: this.wa.isConnected };
  }

  @Post('disconnect')
  @UseGuards(PermGuard) @Perm('whatsapp.manage')
  async disconnect() {
    await this.wa.disconnect();
    return { disconnected: true };
  }

  @Get('qr')
  @UseGuards(PermGuard) @Perm('whatsapp.manage')
  async qr() {
    const qrDataUrl = await this.wa.getQrDataUrl();
    return { qrDataUrl };
  }

  @Get('queue')
  @UseGuards(PermGuard) @Perm('whatsapp.send')
  queue(@Query('limit') limit?: string): object[] {
    return this.wa.listQueue(limit ? parseInt(limit, 10) : 50) as object[];
  }

  @Post('send')
  @UseGuards(PermGuard) @Perm('whatsapp.send')
  send(@Body() body: { billId: string; mobile: string; type: 'bill' | 'receipt' }) {
    this.wa.queueMessage(body.billId, body.mobile, body.type);
    return { queued: true };
  }
}
