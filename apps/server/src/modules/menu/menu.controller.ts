import {
  Controller, Get, Post, Patch, Delete, Param, Body,
  UseGuards, UseInterceptors, UploadedFile, ParseFilePipe,
  MaxFileSizeValidator, FileTypeValidator, Query,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MenuService } from './menu.service';
import { JwtAuthGuard, RolesGuard, Roles } from '../auth/guards';

@Controller('api/menu')
@UseGuards(JwtAuthGuard)
export class MenuController {
  constructor(private readonly menu: MenuService) {}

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
  @UseGuards(RolesGuard) @Roles('admin')
  createCategory(@Body() body: { name: string; sortOrder?: number }) {
    return this.menu.createCategory(body.name, body.sortOrder);
  }

  @Patch('categories/:id')
  @UseGuards(RolesGuard) @Roles('admin')
  updateCategory(
    @Param('id') id: string,
    @Body() body: { name: string; sortOrder: number; isActive: boolean },
  ) {
    return this.menu.updateCategory(id, body.name, body.sortOrder, body.isActive);
  }

  // ── Items ─────────────────────────────────────────────────────────────────

  @Get('items')
  listItems(@Query('includeArchived') includeArchived?: string) {
    return this.menu.listItems(includeArchived === 'true');
  }

  @Get('items/:id')
  getItem(@Param('id') id: string) { return this.menu.getItem(id); }

  @Post('items')
  @UseGuards(RolesGuard) @Roles('admin', 'cashier')
  createItem(@Body() body: {
    categoryId: string; name: string; description?: string;
    basePrice: number; isVeg: boolean; cgstRate: number; sgstRate: number; sortOrder?: number;
  }) { return this.menu.createItem(body); }

  @Patch('items/:id')
  @UseGuards(RolesGuard) @Roles('admin', 'cashier')
  updateItem(@Param('id') id: string, @Body() body: Parameters<MenuService['updateItem']>[1]) {
    return this.menu.updateItem(id, body);
  }

  @Delete('items/:id')
  @UseGuards(RolesGuard) @Roles('admin')
  archiveItem(@Param('id') id: string) {
    this.menu.archiveItem(id);
    return { ok: true };
  }

  @Patch('items/:id/unarchive')
  @UseGuards(RolesGuard) @Roles('admin')
  unarchiveItem(@Param('id') id: string) {
    this.menu.unarchiveItem(id);
    return { ok: true };
  }

  // ── Variants ──────────────────────────────────────────────────────────────

  @Post('items/:itemId/variants')
  @UseGuards(RolesGuard) @Roles('admin')
  createVariant(
    @Param('itemId') itemId: string,
    @Body() body: { name: string; priceDelta: number },
  ) { return this.menu.createVariant(itemId, body.name, body.priceDelta); }

  @Patch('variants/:id')
  @UseGuards(RolesGuard) @Roles('admin')
  updateVariant(@Param('id') id: string, @Body() body: { name: string; priceDelta: number }) {
    return this.menu.updateVariant(id, body.name, body.priceDelta);
  }

  @Delete('variants/:id')
  @UseGuards(RolesGuard) @Roles('admin')
  deleteVariant(@Param('id') id: string) {
    this.menu.deleteVariant(id); return { ok: true };
  }

  // ── Add-ons ───────────────────────────────────────────────────────────────

  @Post('items/:itemId/addons')
  @UseGuards(RolesGuard) @Roles('admin')
  createAddon(@Param('itemId') itemId: string, @Body() body: { name: string; price: number }) {
    return this.menu.createAddon(itemId, body.name, body.price);
  }

  @Patch('addons/:id')
  @UseGuards(RolesGuard) @Roles('admin')
  updateAddon(@Param('id') id: string, @Body() body: { name: string; price: number }) {
    return this.menu.updateAddon(id, body.name, body.price);
  }

  @Delete('addons/:id')
  @UseGuards(RolesGuard) @Roles('admin')
  deleteAddon(@Param('id') id: string) {
    this.menu.deleteAddon(id); return { ok: true };
  }

  // ── CSV import ────────────────────────────────────────────────────────────

  @Post('import-csv')
  @UseGuards(RolesGuard) @Roles('admin')
  @UseInterceptors(FileInterceptor('file'))
  async importCsv(
    @UploadedFile(
      new ParseFilePipe({
        validators: [
          new MaxFileSizeValidator({ maxSize: 1024 * 1024 }),
          new FileTypeValidator({ fileType: /text\/csv|application\/csv|text\/plain/ }),
        ],
        fileIsRequired: false,
      }),
    )
    file: Express.Multer.File | undefined,
    @Body('csv') csvBody?: string,
  ) {
    const csv = file ? file.buffer.toString('utf8') : (csvBody ?? '');
    return this.menu.csvImport(csv);
  }
}
