import {
  Controller, Get, Post, Param, Body, Patch, Delete, UseGuards, Query, BadRequestException,
} from '@nestjs/common';
import { JwtAuthGuard, Roles, RolesGuard, CurrentUser } from '../auth/guards';
import { InventoryService } from './inventory.service';
import type {
  InventoryItem, UnitConversion, Supplier, Purchase, StockBatch, StockMovement,
  StockCount, Adjustment, WastageRecord, Recipe, InventoryDayReportRow, LowStockItem,
  MovementType, NegativeStockPolicy, DeductionMode, StockDeductionTiming,
  StockCountStatus, PurchaseStatus, InventoryUnit,
} from '@restrobill/shared';
import type { JwtPayload } from '../auth/auth.service';

function requireBodyBoolean(v: unknown, def: boolean): boolean { return v === undefined ? def : Boolean(v); }
function requireBodyString(v: unknown, def: string): string {
  if (v === undefined) return def;
  if (typeof v !== 'string') throw new BadRequestException('expected string');
  return v;
}
function requireBodyNumber(v: unknown, def: number): number {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new BadRequestException('expected number');
  return n;
}

@Controller('api/inventory')
@UseGuards(JwtAuthGuard, RolesGuard)
export class InventoryController {
  constructor(private readonly inv: InventoryService) {}

  // ─── Settings ─────────────────────────────────────────────────────────────

  @Get('settings')
  @Roles('admin', 'cashier', 'waiter')
  settings() {
    return this.inv.getInventorySettings();
  }

  @Patch('settings')
  @Roles('admin')
  updateSettings(@Body() body: any, @CurrentUser() user: JwtPayload) {
    this.inv.updateInventorySettings(body as any);
    return { ok: true };
  }

  // ─── Inventory items ──────────────────────────────────────────────────────

  @Get('items')
  @Roles('admin', 'cashier', 'waiter')
  listItems(@Query('active') active: string | undefined) {
    return this.inv.listItems(active === undefined || active !== 'false');
  }

  @Get('items/:id')
  @Roles('admin', 'cashier', 'waiter')
  getItem(@Param('id') id: string) {
    return this.inv.getItem(id);
  }

  @Post('items')
  @Roles('admin', 'cashier')
  createItem(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.inv.createItem({
      name: requireBodyString(b['name'], ''),
      sku: b['sku'] ?? null,
      category: b['category'] ?? null,
      purchaseUnit: b['purchaseUnit'] as any,
      storageUnit: b['storageUnit'] as any,
      recipeUnit: b['recipeUnit'] as any,
      purchaseToStorage: requireBodyNumber(b['purchaseToStorage'], 1),
      storageToRecipe: requireBodyNumber(b['storageToRecipe'], 1),
      minStock: requireBodyNumber(b['minStock'], 0),
      lowStockAlert: requireBodyBoolean(b['lowStockAlert'], false),
      negativeStockPolicy: (b['negativeStockPolicy'] as any) ?? 'warn',
    }, user.sub);
  }

  @Patch('items/:id')
  @Roles('admin', 'cashier')
  updateItem(@Param('id') id: string, @Body() body: any, @CurrentUser() user: JwtPayload) {
    return this.inv.updateItem(id, body as any, user.sub);
  }

  // ─── Unit conversions ─────────────────────────────────────────────────────

  @Get('conversions')
  @Roles('admin', 'cashier', 'waiter')
  listConversions() {
    return this.inv.listConversions();
  }

  @Post('conversions')
  @Roles('admin', 'cashier')
  upsertConversion(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.inv.upsertConversion(b['fromUnit'] as any, b['toUnit'] as any, Number(b['factor']), user.sub);
  }

  // ─── Suppliers ────────────────────────────────────────────────────────────

  @Get('suppliers')
  @Roles('admin', 'cashier', 'waiter')
  listSuppliers(@Query('active') active: string | undefined) {
    return this.inv.listSuppliers(active === undefined || active !== 'false');
  }

  @Get('suppliers/:id')
  @Roles('admin', 'cashier', 'waiter')
  getSupplier(@Param('id') id: string) {
    return this.inv.getSupplier(id);
  }

  @Post('suppliers')
  @Roles('admin', 'cashier')
  createSupplier(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.inv.createSupplier({ name: requireBodyString(b['name'], ''), phone: b['phone'] ?? null, email: b['email'] ?? null, gstin: b['gstin'] ?? null, address: b['address'] ?? null }, user.sub);
  }

  @Patch('suppliers/:id')
  @Roles('admin', 'cashier')
  updateSupplier(@Param('id') id: string, @Body() body: any, @CurrentUser() user: JwtPayload) {
    return this.inv.updateSupplier(id, body as any, user.sub);
  }

  // ─── Purchases ────────────────────────────────────────────────────────────

  @Get('purchases')
  @Roles('admin', 'cashier', 'waiter')
  listPurchases() {
    return this.inv.listPurchases();
  }

  @Get('purchases/:id')
  @Roles('admin', 'cashier', 'waiter')
  getPurchase(@Param('id') id: string) {
    return this.inv.getPurchase(id);
  }

  @Post('purchases')
  @Roles('admin', 'cashier')
  createPurchase(@Body() body: any, @CurrentUser() user: JwtPayload) {
    return this.inv.createPurchase(body as any, user.sub);
  }

  @Post('purchases/:id/receive')
  @Roles('admin', 'cashier')
  receivePurchase(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.inv.receivePurchase(id, user.sub);
  }

  // ─── Batches / stock ──────────────────────────────────────────────────────

  @Get('batches')
  @Roles('admin', 'cashier', 'waiter')
  listBatches(@Query('item') item: string | undefined) {
    return this.inv.listBatches(item);
  }

  @Get('stock')
  @Roles('admin', 'cashier', 'waiter')
  currentStock(@Query('item') item: string | undefined) {
    if (!item) throw new BadRequestException('item query required');
    return { itemId: item, quantity: this.inv.currentStorageQty(item), unit: this.inv.getItem(item).storageUnit };
  }

  @Get('low-stock')
  @Roles('admin', 'cashier', 'waiter')
  lowStock(): LowStockItem[] {
    return this.inv.pendingLowStockAlerts();
  }

  // ─── Movements ────────────────────────────────────────────────────────────

  @Get('movements')
  @Roles('admin', 'cashier', 'waiter')
  listMovements(@Query('item') item: string | undefined, @Query('from') from: string | undefined, @Query('to') to: string | undefined) {
    return this.inv.listMovements(item, from, to);
  }

  @Post('deduct')
  @Roles('admin', 'cashier')
  deduct(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    const consumptions = b['consumptions'] as { itemId: string; qtyStorage: number; unit: InventoryUnit }[];
    const referenceType = requireBodyString(b['referenceType'], '');
    const referenceId = requireBodyString(b['referenceId'], '');
    return this.inv.deductStock(consumptions, referenceType, referenceId, user.sub, user.name);
  }

  @Post('restore')
  @Roles('admin', 'cashier')
  restore(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    const consumptions = b['consumptions'] as { itemId: string; qtyStorage: number; unit: InventoryUnit }[];
    const referenceType = requireBodyString(b['referenceType'], '');
    const referenceId = requireBodyString(b['referenceId'], '');
    const writeOff = requireBodyBoolean(b['writeOff'], false);
    this.inv.restoreStock(consumptions, referenceType, referenceId, user.sub, writeOff);
    return { ok: true };
  }

  // ─── Adjustments ──────────────────────────────────────────────────────────

  @Get('adjustments')
  @Roles('admin', 'cashier', 'waiter')
  listAdjustments() {
    return this.inv.listAdjustments();
  }

  @Post('adjustments')
  @Roles('admin', 'cashier')
  createAdjustment(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.inv.createAdjustment({
      inventoryItemId: requireBodyString(b['inventoryItemId'], ''),
      quantity: Number(b['quantity']),
      unit: b['unit'] as any,
      reason: b['reason'] ?? null,
      type: b['type'] as 'add' | 'reduce',
    }, user.sub, user.name);
  }

  // ─── Wastage ──────────────────────────────────────────────────────────────

  @Get('wastage')
  @Roles('admin', 'cashier', 'waiter')
  listWastage() {
    return this.inv.listWastage();
  }

  @Post('wastage')
  @Roles('admin', 'cashier')
  createWastage(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.inv.createWastage({
      inventoryItemId: requireBodyString(b['inventoryItemId'], ''),
      quantity: Number(b['quantity']),
      unit: b['unit'] as any,
      reason: b['reason'] ?? null,
      costPerUnit: Number(b['costPerUnit'] ?? 0),
    }, user.sub, user.name);
  }

  // ─── Stock counts ─────────────────────────────────────────────────────────

  @Get('counts')
  @Roles('admin', 'cashier', 'waiter')
  listCounts() {
    return this.inv.listCounts();
  }

  @Post('counts')
  @Roles('admin', 'cashier')
  createCount(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.inv.createCount({ countDate: requireBodyString(b['countDate'], ''), notes: b['notes'] ?? null }, user.sub, null);
  }

  @Post('counts/:countId/items')
  @Roles('admin', 'cashier')
  recordCountItem(@Param('countId') countId: string, @Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return this.inv.recordCountItem(countId, requireBodyString(b['inventoryItemId'], ''), Number(b['countedQty']), user.sub);
  }

  @Post('counts/:countId/approve')
  @Roles('admin')
  approveCount(@Param('countId') countId: string, @CurrentUser() user: JwtPayload) {
    return this.inv.approveCount(countId, user.sub, null);
  }

  // ─── Day-end report ───────────────────────────────────────────────────────

  @Get('reports/day')
  @Roles('admin', 'cashier')
  dayReport(@Query('from') from: string | undefined, @Query('to') to: string | undefined): InventoryDayReportRow[] {
    if (!from || !to) throw new BadRequestException('from and to dates required');
    return this.inv.dayReport(from, to);
  }

  // ─── Recipes ──────────────────────────────────────────────────────────────

  @Get('recipes')
  @Roles('admin', 'cashier', 'waiter')
  listRecipes() {
    return this.inv.listRecipes();
  }

  @Get('recipes/:id')
  @Roles('admin', 'cashier', 'waiter')
  getRecipe(@Param('id') id: string) {
    return this.inv.getRecipe(id);
  }

  @Post('recipes')
  @Roles('admin', 'cashier')
  createRecipe(@Body() body: any, @CurrentUser() user: JwtPayload) {
    return this.inv.createRecipe(body as any, user.sub);
  }

  @Patch('recipes/:id')
  @Roles('admin', 'cashier')
  updateRecipe(@Param('id') id: string, @Body() body: any, @CurrentUser() user: JwtPayload) {
    return this.inv.updateRecipe(id, body as any, user.sub);
  }

  // ─── Reservations ─────────────────────────────────────────────────────────

  @Post('reserve')
  @Roles('admin', 'cashier')
  reserve(@Body() body: any, @CurrentUser() user: JwtPayload) {
    const b = body as any;
    return { reservationId: this.inv.reserveStock(requireBodyString(b['inventoryItemId'], ''), Number(b['quantity']), b['unit'] as any, requireBodyString(b['referenceType'], ''), requireBodyString(b['referenceId'], ''), Number(b['ttlSeconds'] ?? 300), user.sub) };
  }

  @Delete('reserve/:reservationId')
  @Roles('admin', 'cashier')
  release(@Param('reservationId') reservationId: string) {
    this.inv.releaseStock(reservationId);
    return { ok: true };
  }
}
