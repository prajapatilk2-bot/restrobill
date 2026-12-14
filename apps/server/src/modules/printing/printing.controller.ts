import { Controller, Get, Post, Param, UseGuards, Query } from '@nestjs/common';
import { PrintingService } from './printing.service';
import { JwtAuthGuard, RolesGuard, Roles } from '../auth/guards';

@Controller('api/print')
@UseGuards(JwtAuthGuard)
export class PrintingController {
  constructor(private readonly printing: PrintingService) {}

  @Get('jobs')
  listJobs(@Query('limit') limit?: string) {
    return this.printing.listJobs(limit ? parseInt(limit, 10) : 50);
  }

  @Post('test')
  @UseGuards(RolesGuard) @Roles('admin', 'cashier')
  testPrint() {
    return this.printing.testPrint();
  }

  @Post('jobs/:id/retry')
  @UseGuards(RolesGuard) @Roles('admin', 'cashier')
  retryJob(@Param('id') id: string) {
    return this.printing.retryJob(id);
  }
}
