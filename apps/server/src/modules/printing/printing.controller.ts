import { Perm, PermGuard } from '../access/perm.guard';
import { Body, Controller, Get, Post, Put, Param, UseGuards, Query } from '@nestjs/common';
import { PrintingService } from './printing.service';
import { PrinterSetupService } from './printer-setup.service';
import { JwtAuthGuard } from '../auth/guards';

@Controller('api/print')
@UseGuards(JwtAuthGuard)
export class PrintingController {
  constructor(
    private readonly printing: PrintingService,
    private readonly setup: PrinterSetupService,
  ) {}

  // ── Queue ──────────────────────────────────────────────────────────────

  @Get('jobs')
  listJobs(@Query('limit') limit?: string) {
    return this.printing.listJobs(limit ? parseInt(limit, 10) : 50);
  }

  /** Red banner on the POS screen: which printers are not working. */
  @Get('health')
  health() {
    return this.printing.getHealth();
  }

  @Post('test')
  @UseGuards(PermGuard) @Perm('print.queue')
  testPrint() {
    return this.printing.testPrint();
  }

  @Post('jobs/:id/retry')
  @UseGuards(PermGuard) @Perm('print.queue')
  retryJob(@Param('id') id: string) {
    return this.printing.retryJob(id);
  }

  // ── Browser printing ───────────────────────────────────────────────────

  @Get('browser-waiting')
  browserWaiting() {
    return this.printing.waitingBrowserJobs();
  }

  @Get('jobs/:id/doc')
  jobDoc(@Param('id') id: string) {
    return this.printing.getJobDoc(id);
  }

  @Post('jobs/:id/claim')
  claim(@Param('id') id: string) {
    return { claimed: this.printing.claimBrowserJob(id) };
  }

  @Post('jobs/:id/browser-printed')
  browserPrinted(@Param('id') id: string) {
    return this.printing.markBrowserPrinted(id);
  }

  @Post('jobs/:id/browser')
  @UseGuards(PermGuard) @Perm('print.queue')
  toBrowser(@Param('id') id: string) {
    return this.printing.rerouteToBrowser(id);
  }

  @Post('slots/:slot/browser')
  @UseGuards(PermGuard) @Perm('print.queue')
  slotToBrowser(@Param('slot') slot: string) {
    return this.printing.rerouteSlotToBrowser(slot);
  }

  // ── Printer Setup screen (Admin) ───────────────────────────────────────

  @Get('setup')
  @UseGuards(PermGuard) @Perm('settings.printers')
  getSetup() {
    return { setup: this.setup.get(), configured: this.setup.isConfigured() };
  }

  @Put('setup')
  @UseGuards(PermGuard) @Perm('settings.printers')
  saveSetup(@Body() body: unknown) {
    return { setup: this.setup.save(body), configured: true };
  }

  @Get('windows-printers')
  @UseGuards(PermGuard) @Perm('settings.printers')
  windowsPrinters() {
    return this.printing.windowsPrinters();
  }

  @Get('com-ports')
  @UseGuards(PermGuard) @Perm('settings.printers')
  comPorts() {
    return this.printing.comPorts();
  }

  @Post('scan')
  @UseGuards(PermGuard) @Perm('settings.printers')
  scan() {
    return this.printing.scan();
  }

  @Post('test-slot')
  @UseGuards(PermGuard) @Perm('settings.printers')
  testSlot(@Body() body: { slot?: unknown; label?: string }) {
    return this.printing.testSlot(body?.slot, String(body?.label ?? 'Printer').slice(0, 60));
  }
}
