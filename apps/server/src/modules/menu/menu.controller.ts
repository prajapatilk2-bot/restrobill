import {
  Controller, Get, Post, Patch, Delete, Param, Body,
  UseGuards, UseInterceptors, UploadedFile, BadRequestException, Query, Req,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MenuService } from './menu.service';
import { JwtAuthGuard, CurrentUser } from '../auth/guards';
import type { JwtPayload } from '../auth/auth.service';
import { Perm, PermGuard } from '../access/perm.guard';
import { PermissionsService, type AuthorizedRequest } from '../access/permissions.service';
import { AuditService } from '../access/audit.service';

@Controller('api/menu')
@UseGuards(JwtAuthGuard)
export class MenuController {
  constructor(
    private readonly menu: MenuService,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
  ) {}

  // ── Categories ────────────────────────────────────────────────────────────

  @Get('categories')
  async listCategories(@Query('withItems') withItems?: string) {
    const cats = this.menu.listCategories();
    if (withItems !== 'true') return cats;
    // Attach items to each category for the waiter app
    const items = this.menu.listItems(false);
    return cats.map((c) => ({ ...c, items: items.filter((i) => i.categoryId === c.id) }));
  }

  @Post('categories')
  @UseGuards(PermGuard) @Perm('menu.edit')
  createCategory(@Body() body: { name: string; sortOrder?: number }) {
    return this.menu.createCategory(body.name, body.sortOrder);
  }

  @Patch('categories/:id')
  @UseGuards(PermGuard) @Perm('menu.edit')
  updateCategory(
    @Param('id') id: string,
    @Body() body: { name?: string; sortOrder?: number; isActive?: boolean },
  ) {
    return this.menu.updateCategory(id, body);
  }

  // ── Items ─────────────────────────────────────────────────────────────────

  @Get('items')
  listItems(@Query('includeArchived') includeArchived?: string) {
    return this.menu.listItems(includeArchived === 'true');
  }

  @Get('items/:id')
  getItem(@Param('id') id: string) { return this.menu.getItem(id); }

  @Post('items')
  @UseGuards(PermGuard) @Perm('menu.edit', 'price.edit')
  createItem(@CurrentUser() user: JwtPayload, @Body() body: {
    categoryId: string; name: string; description?: string;
    basePrice: number; isVeg: boolean; cgstRate: number; sgstRate: number; sortOrder?: number;
  }) {
    return this.audit.with(() => this.menu.createItem(body), (i) => ({
      user, action: 'menu.item.create', entity: 'menu_item', entityId: i.id, summary: `Added ${i.name} at Rs.${(i.basePrice / 100).toFixed(2)}`, after: { basePrice: i.basePrice, cgstRate: i.cgstRate, sgstRate: i.sgstRate },
    }));
  }

  @Patch('items/:id')
  @UseGuards(PermGuard) @Perm('menu.edit')
  async updateItem(@CurrentUser() user: JwtPayload, @Req() req: AuthorizedRequest, @Param('id') id: string, @Body() body: Parameters<MenuService['updateItem']>[1]) {
    const before = this.menu.getItem(id);
    const money = (['basePrice', 'cgstRate', 'sgstRate'] as const).filter((k) => body[k] !== undefined && body[k] !== before[k]);
    if (money.length) await this.perms.authorize(req, 'price.edit');
    return this.audit.with(() => this.menu.updateItem(id, body), (i) => money.length ? {
      user, action: 'price.edit', entity: 'menu_item', entityId: id, summary: `Changed the price or tax of ${i.name}`,
      before: Object.fromEntries(money.map((k) => [k, before[k]])), after: Object.fromEntries(money.map((k) => [k, i[k]])),
    } : null);
  }

  @Delete('items/:id')
  @UseGuards(PermGuard) @Perm('menu.edit')
  archiveItem(@Param('id') id: string) {
    this.menu.archiveItem(id);
    return { ok: true };
  }

  @Patch('items/:id/unarchive')
  @UseGuards(PermGuard) @Perm('menu.edit')
  unarchiveItem(@Param('id') id: string) {
    this.menu.unarchiveItem(id);
    return { ok: true };
  }

  // ── Variants ──────────────────────────────────────────────────────────────

  @Post('items/:itemId/variants')
  @UseGuards(PermGuard) @Perm('menu.edit', 'price.edit')
  createVariant(
    @Param('itemId') itemId: string,
    @Body() body: { name: string; priceDelta: number },
  ) { return this.menu.createVariant(itemId, body.name, body.priceDelta); }

  @Patch('variants/:id')
  @UseGuards(PermGuard) @Perm('menu.edit', 'price.edit')
  updateVariant(@Param('id') id: string, @Body() body: { name: string; priceDelta: number }) {
    return this.menu.updateVariant(id, body.name, body.priceDelta);
  }

  @Delete('variants/:id')
  @UseGuards(PermGuard) @Perm('menu.edit')
  deleteVariant(@Param('id') id: string) {
    this.menu.deleteVariant(id); return { ok: true };
  }

  // ── Add-ons ───────────────────────────────────────────────────────────────

  @Post('items/:itemId/addons')
  @UseGuards(PermGuard) @Perm('menu.edit', 'price.edit')
  createAddon(@Param('itemId') itemId: string, @Body() body: { name: string; price: number }) {
    return this.menu.createAddon(itemId, body.name, body.price);
  }

  @Patch('addons/:id')
  @UseGuards(PermGuard) @Perm('menu.edit', 'price.edit')
  updateAddon(@Param('id') id: string, @Body() body: { name: string; price: number }) {
    return this.menu.updateAddon(id, body.name, body.price);
  }

  @Delete('addons/:id')
  @UseGuards(PermGuard) @Perm('menu.edit')
  deleteAddon(@Param('id') id: string) {
    this.menu.deleteAddon(id); return { ok: true };
  }

  // ── CSV import ────────────────────────────────────────────────────────────

  @Post('import-csv')
  @UseGuards(PermGuard) @Perm('menu.edit', 'price.edit')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 1024 * 1024 } }))
  async importCsv(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body('csv') csvBody?: string,
  ) {
    if (file) {
      // Browsers report .csv files as text/csv, application/vnd.ms-excel (Windows), text/plain or
      // application/octet-stream, so we accept the file by its name OR any of those types.
      const nameOk = /\.(csv|txt)$/i.test(file.originalname ?? '');
      const typeOk = /^(text\/csv|application\/csv|text\/plain|application\/vnd\.ms-excel|application\/octet-stream)\b/i.test(file.mimetype ?? '');
      if (!nameOk && !typeOk) throw new BadRequestException('Please choose a .csv file');
    }
    const csv = file ? file.buffer.toString('utf8') : (csvBody ?? '');
    if (!csv.trim()) throw new BadRequestException('The CSV file is empty');
    return this.menu.csvImport(csv);
  }
}
