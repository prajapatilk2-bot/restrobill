import { Controller, Get, Post, Body, Query, UseGuards } from '@nestjs/common';
import { WhatsappService } from './whatsapp.service';
import { JwtAuthGuard, RolesGuard, Roles } from '../auth/guards';

@Controller('api/whatsapp')
@UseGuards(JwtAuthGuard)
export class WhatsappController {
  constructor(private readonly wa: WhatsappService) {}

  @Get('status')
  status() {
    return { connected: this.wa.isConnected };
  }

  @Post('disconnect')
  @UseGuards(RolesGuard) @Roles('admin')
  async disconnect() {
    await this.wa.disconnect();
    return { disconnected: true };
  }

  @Get('qr')
  @UseGuards(RolesGuard) @Roles('admin')
  async qr() {
    const qrDataUrl = await this.wa.getQrDataUrl();
    return { qrDataUrl };
  }

  @Get('queue')
  @UseGuards(RolesGuard) @Roles('admin', 'cashier')
  queue(@Query('limit') limit?: string): object[] {
    return this.wa.listQueue(limit ? parseInt(limit, 10) : 50) as object[];
  }

  @Post('send')
  @UseGuards(RolesGuard) @Roles('admin', 'cashier')
  send(@Body() body: { billId: string; mobile: string; type: 'bill' | 'receipt' }) {
    this.wa.queueMessage(body.billId, body.mobile, body.type);
    return { queued: true };
  }
}
