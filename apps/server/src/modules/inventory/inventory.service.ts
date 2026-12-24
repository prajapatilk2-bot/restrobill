import { Injectable, Logger, ForbiddenException, NotFoundException, BadRequestException, OnModuleInit } from '@nestjs/common';
import * as crypto from 'crypto';
import Database from 'better-sqlite3';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import type {
  InventoryItem, UnitConversion, Supplier, Purchase, PurchaseItem, StockBatch,
  StockMovement, StockCount, StockCountItem, Adjustment, WastageRecord, Recipe,
  RecipeIngredient, InventoryDayReportRow, LowStockItem,
  MovementType, NegativeStockPolicy, DeductionMode, StockDeductionTiming,
  StockDeductedPayload, StockLowPayload, PurchaseReceivedPayload,
  StockAdjustedPayload, StockWastedPayload,
  DomainEvent, InventoryUnit, PurchaseStatus, StockCountStatus,
  KotCreatedPayload, BillFinalizedPayload, OrderItemCancelledPayload,
  BillRefundedPayload,
} from '@restrobill/shared';

const UUID_RE = /^[0-9a-f-]{36}$/;
function requireUuid(id: unknown, field = 'id'): string {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new BadRequestException(`${field} must be a valid UUID`);
  return id;
}
function requireString(v: unknown, field = 'value'): string {
  if (typeof v !== 'string' || v.trim().length === 0) throw new BadRequestException(`${field} is required`);
  return v.trim();
}
function requireNumber(v: unknown, field = 'value'): number {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new BadRequestException(`${field} must be a number`);
  return n;
}
function nowIso(): string { return new Date().toISOString(); }
function uid(): string { return requireUuid(crypto.randomUUID(), 'uuid'); }

interface InventorySettingsRow {
  inventory_enabled: number; low_stock_alerts_enabled: number;
  stock_deduction_timing: string; negative_stock_policy: string; default_deduction_mode: string;
}

// row shapes
interface ItemRow {
  id: string; name: string; sku: string | null; category: string | null;
  purchase_unit: string; storage_unit: string; recipe_unit: string;
  purchase_to_storage: number; storage_to_recipe: number;
  min_stock: number; low_stock_alert: number; negative_stock_policy: string;
  is_active: number; created_at: string; updated_at: string; device_id: string;
}
interface ConversionRow { id: string; from_unit: string; to_unit: string; factor: number; device_id: string; }
interface SupplierRow { id: string; name: string; phone: string | null; email: string | null; gstin: string | null; address: string | null; is_active: number; created_at: string; updated_at: string; device_id: string; }
interface PurchaseRow {
  id: string; supplier_id: string | null; purchase_date: string; invoice_no: string | null;
  total_amount: number; status: string; received_by: string | null; notes: string | null;
  created_at: string; updated_at: string; device_id: string;
}
interface PurchaseItemRow {
  id: string; purchase_id: string; inventory_item_id: string; inventory_item_name: string;
  quantity: number; unit: string; unit_cost: number; batch_no: string | null;
  mfg_date: string | null; expiry_date: string | null; device_id: string;
}
interface BatchRow {
  id: string; inventory_item_id: string; quantity: number; unit: string;
  cost_per_unit: number; batch_no: string | null; mfg_date: string | null;
  expiry_date: string | null; received_date: string | null; device_id: string;
}
interface MovementRow {
  id: string; inventory_item_id: string; type: string; quantity: number; unit: string;
  reason: string | null; reference_type: string | null; reference_id: string | null;
  created_by: string; created_at: string; device_id: string;
}
interface CountRow {
  id: string; count_date: string; status: string; created_by: string; approved_by: string | null;
  notes: string | null; created_at: string; device_id: string;
}
interface CountItemRow {
  id: string; stock_count_id: string; inventory_item_id: string; inventory_item_name: string;
  expected_qty: number; counted_qty: number | null; variance_qty: number | null; device_id: string;
}
interface AdjustmentRow {
  id: string; inventory_item_id: string; quantity: number; unit: string; reason: string | null;
  type: string; created_by: string; created_at: string; device_id: string;
}
interface WastageRow {
  id: string; inventory_item_id: string; quantity: number; unit: string; reason: string | null;
  cost_per_unit: number; total_cost: number; created_by: string; created_at: string; device_id: string;
}
interface RecipeRow {
  id: string; menu_item_id: string; variant_id: string | null; addon_id: string | null;
  deduction_mode: string; yield_qty: number; yield_unit: string; wastage_pct: number;
  is_active: number; created_at: string; updated_at: string; device_id: string;
}
interface RecipeIngredientRow {
  id: string; recipe_id: string; inventory_item_id: string; inventory_item_name: string;
  quantity: number; unit: string; device_id: string;
}
interface ReservationRow {
  id: string; inventory_item_id: string; quantity: number; unit: string;
  reference_type: string; reference_id: string; expires_at: string; created_at: string; device_id: string;
}

function mapItem(r: ItemRow): InventoryItem {
  return {
    id: r.id, name: r.name, sku: r.sku, category: r.category,
    purchaseUnit: r.purchase_unit as InventoryUnit, storageUnit: r.storage_unit as InventoryUnit,
    recipeUnit: r.recipe_unit as InventoryUnit,
    purchaseToStorage: r.purchase_to_storage, storageToRecipe: r.storage_to_recipe,
    minStock: r.min_stock, lowStockAlert: Boolean(r.low_stock_alert),
    negativeStockPolicy: r.negative_stock_policy as NegativeStockPolicy,
    isActive: Boolean(r.is_active), createdAt: r.created_at, updatedAt: r.updated_at, deviceId: r.device_id,
  };
}
function mapConversion(r: ConversionRow): UnitConversion {
  return { id: r.id, fromUnit: r.from_unit as InventoryUnit, toUnit: r.to_unit as InventoryUnit, factor: r.factor, deviceId: r.device_id };
}
function mapSupplier(r: SupplierRow): Supplier {
  return { id: r.id, name: r.name, phone: r.phone, email: r.email, gstin: r.gstin, address: r.address, isActive: Boolean(r.is_active), createdAt: r.created_at, updatedAt: r.updated_at, deviceId: r.device_id };
}
function mapPurchaseItem(r: PurchaseItemRow): PurchaseItem {
  return { id: r.id, purchaseId: r.purchase_id, inventoryItemId: r.inventory_item_id, inventoryItemName: r.inventory_item_name, quantity: r.quantity, unit: r.unit as InventoryUnit, unitCost: r.unit_cost, batchNo: r.batch_no, mfgDate: r.mfg_date, expiryDate: r.expiry_date, deviceId: r.device_id };
}
function mapPurchase(r: PurchaseRow, items: PurchaseItem[]): Purchase {
  return { id: r.id, supplierId: r.supplier_id, purchaseDate: r.purchase_date, invoiceNo: r.invoice_no, totalAmount: r.total_amount, status: r.status as PurchaseStatus, receivedBy: r.received_by, receivedByName: null, notes: r.notes, createdAt: r.created_at, updatedAt: r.updated_at, deviceId: r.device_id, items };
}
function mapBatch(r: BatchRow): StockBatch {
  return { id: r.id, inventoryItemId: r.inventory_item_id, inventoryItemName: '', quantity: r.quantity, unit: r.unit as InventoryUnit, costPerUnit: r.cost_per_unit, batchNo: r.batch_no, mfgDate: r.mfg_date, expiryDate: r.expiry_date, receivedDate: r.received_date, deviceId: r.device_id };
}
function mapMovement(r: MovementRow, name: string): StockMovement {
  return { id: r.id, inventoryItemId: r.inventory_item_id, inventoryItemName: name, type: r.type as MovementType, quantity: r.quantity, unit: r.unit as InventoryUnit, reason: r.reason, referenceType: r.reference_type, referenceId: r.reference_id, createdBy: r.created_by, createdByName: null, createdAt: r.created_at, deviceId: r.device_id };
}
function mapCountItem(r: CountItemRow): StockCountItem {
  return { id: r.id, stockCountId: r.stock_count_id, inventoryItemId: r.inventory_item_id, inventoryItemName: r.inventory_item_name, expectedQty: r.expected_qty, countedQty: r.counted_qty, varianceQty: r.variance_qty, deviceId: r.device_id };
}
function mapCount(r: CountRow, items: StockCountItem[], createdByName: string | null, approvedByName: string | null): StockCount {
  return { id: r.id, countDate: r.count_date, status: r.status as StockCountStatus, createdBy: r.created_by, createdByName, approvedBy: r.approved_by, approvedByName, approvedAt: null, notes: r.notes, createdAt: r.created_at, deviceId: r.device_id, items };
}
function mapAdjustment(r: AdjustmentRow, name: string): Adjustment {
  return { id: r.id, inventoryItemId: r.inventory_item_id, inventoryItemName: name, quantity: r.quantity, unit: r.unit as InventoryUnit, reason: r.reason, type: r.type as 'add' | 'reduce', createdBy: r.created_by, createdByName: null, createdAt: r.created_at, deviceId: r.device_id };
}
function mapWastage(r: WastageRow, name: string): WastageRecord {
  return { id: r.id, inventoryItemId: r.inventory_item_id, inventoryItemName: name, quantity: r.quantity, unit: r.unit as InventoryUnit, reason: r.reason, costPerUnit: r.cost_per_unit, totalCost: r.total_cost, createdBy: r.created_by, createdByName: null, createdAt: r.created_at, deviceId: r.device_id };
}
function mapRecipe(r: RecipeRow, ingredients: RecipeIngredient[]): Recipe {
  return { id: r.id, menuItemId: r.menu_item_id, menuItemName: '', variantId: r.variant_id, variantName: null, addonId: r.addon_id, addonName: null, deductionMode: r.deduction_mode as DeductionMode, yieldQty: r.yield_qty, yieldUnit: r.yield_unit as InventoryUnit, wastagePct: r.wastage_pct, isActive: Boolean(r.is_active), createdAt: r.created_at, updatedAt: r.updated_at, deviceId: r.device_id, ingredients };
}
function mapRecipeIngredient(r: RecipeIngredientRow): RecipeIngredient {
  return { id: r.id, recipeId: r.recipe_id, inventoryItemId: r.inventory_item_id, inventoryItemName: r.inventory_item_name, quantity: r.quantity, unit: r.unit as InventoryUnit, deviceId: r.device_id };
}

/** Convert a quantity from one unit to another using registered conversions. */
function convertUnits(raw: { prepare(sql: string): { get(...a: unknown[]): unknown } }, from: InventoryUnit, to: InventoryUnit, qty: number): number {
  if (from === to) return qty;
  const row = raw.prepare('SELECT factor FROM unit_conversions WHERE from_unit=? AND to_unit=?').get(from, to) as { factor: number } | undefined;
  if (!row) throw new BadRequestException(`No unit conversion from ${from} to ${to}`);
  return qty * row.factor;
}

/** Quantity of an item in storage units. */
function storageQty(raw: any, item: InventoryItem, qty: number, unit: InventoryUnit): number {
  // qty is in `unit`; convert to purchase units, then storage units
  const inPurchase = unit === item.purchaseUnit ? qty : convertUnits(raw, unit, item.purchaseUnit, qty);
  return inPurchase * item.purchaseToStorage;
}

@Injectable()
export class InventoryService implements OnModuleInit {
  private readonly logger = new Logger(InventoryService.name);

  constructor(private readonly db: DatabaseService, private readonly events: EventsService) {}

  onModuleInit(): void {
    // Stock deduction is driven by the same domain events KOT and billing already emit.
    // When the setting says so, we deduct on KOT creation or on bill finalization;
    // we restore on item cancellation and on bill refund/void. Each movement is
    // recorded once per (reference type, reference id) even if the event runs twice.
    this.events.on<KotCreatedPayload>('kot.created', (e) => this.onKotCreated(e));
    this.events.on<BillFinalizedPayload>('bill.finalized', (e) => this.onBillFinalized(e));
    this.events.on<OrderItemCancelledPayload>('order.item_cancelled', (e) => this.onOrderItemCancelled(e));
    this.events.on<{ billId: string; reason?: string; voidedBy: string }>('bill.voided', (e) => this.onBillVoided(e.payload));
    this.events.on<BillRefundedPayload>('bill.refunded', (e) => this.onBillRefunded(e));
  }

  // ─── Settings helpers ─────────────────────────────────────────────────────

  private inventorySettings(): InventorySettingsRow {
    const row = this.db.raw.prepare('SELECT inventory_enabled, low_stock_alerts_enabled, stock_deduction_timing, negative_stock_policy, default_deduction_mode FROM restaurant_settings WHERE id=1').get() as InventorySettingsRow | undefined;
    if (!row) throw new Error('Restaurant settings row missing – migration 006 not run?');
    return row;
  }
  private timing(): StockDeductionTiming { return this.inventorySettings().stock_deduction_timing as StockDeductionTiming; }
  private defaultDeductionMode(): DeductionMode { return this.inventorySettings().default_deduction_mode as DeductionMode; }
  private negPolicy(): NegativeStockPolicy { return this.inventorySettings().negative_stock_policy as NegativeStockPolicy; }

  /** Has a usage movement already been recorded for this reference? (idempotency guard for double-fired events) */
  private alreadyDeducted(referenceType: string, referenceId: string): boolean {
    const row = this.db.raw
      .prepare<[string, string], { n: number }>('SELECT COUNT(*) AS n FROM stock_movements WHERE reference_type=? AND reference_id=? AND type=\'usage\'')
      .get(referenceType, referenceId);
    return Number(row?.n ?? 0) > 0;
  }
  private alreadyRestored(referenceType: string, referenceId: string): boolean {
    const row = this.db.raw
      .prepare<[string, string], { n: number }>('SELECT COUNT(*) AS n FROM stock_movements WHERE reference_type=? AND reference_id=? AND type IN (\'return\',\'wastage\')')
      .get(referenceType, referenceId);
    return Number(row?.n ?? 0) > 0;
  }

  /** Resolve the actor who triggered a KOT/bill event, falling back to any active user when unknown. */
  private actorFor(orderId: string | undefined): string {
    if (!orderId) {
      const row = this.db.raw.prepare<[], { id: string }>('SELECT id FROM users WHERE is_active=1 LIMIT 1').get();
      return row?.id ?? '';
    }
    const row = this.db.raw.prepare<[string], { waiter_user_id: string | null }>('SELECT waiter_user_id FROM orders WHERE id=?').get(orderId);
    return row?.waiter_user_id ?? this.db.raw.prepare<[], { id: string }>('SELECT id FROM users WHERE is_active=1 LIMIT 1').get()?.id ?? '';
  }

  // ─── Event hooks: KOT / billing → stock deduction ─────────────────────────

  private onKotCreated(e: DomainEvent<KotCreatedPayload>): void {
    try {
      const { kotId, isCancel, orderId } = e.payload;
      if (isCancel) return; // a cancel KOT removes items, it does not consume stock
      if (this.timing() !== 'at_kot') return;
      if (this.alreadyDeducted('kot', kotId)) return;
      const items = this.db.raw.prepare<[string], any>(`
        SELECT oi.menu_item_id AS menuItemId, oi.variant_id AS variantId, oi.quantity
        FROM kot_items ki JOIN order_items oi ON oi.id = ki.order_item_id WHERE ki.kot_id = ?
      `).all(kotId);
      if (items.length === 0) return;
      const consumptions = this.planDeduction(
        items.map((i: any) => ({ menuItemId: i.menuItemId, variantId: i.variantId, quantity: i.quantity })),
        this.defaultDeductionMode(),
      );
      if (consumptions.length === 0) return;
      this.deductStock(consumptions, 'kot', kotId, this.actorFor(orderId), null);
    } catch (err) {
      this.logger.error(`Stock deduction failed for KOT ${e.payload.kotId}: ${(err as Error).message}`);
    }
  }

  private onBillFinalized(e: DomainEvent<BillFinalizedPayload>): void {
    try {
      const { billId } = e.payload;
      if (this.timing() !== 'at_bill') return;
      if (this.alreadyDeducted('bill', billId)) return;
      const items = this.db.raw.prepare<[string], any>(`
        SELECT menu_item_id AS menuItemId, NULL AS variantId, quantity FROM bill_items WHERE bill_id = ?
      `).all(billId);
      const consumptions = this.planDeduction(
        items.map((i: any) => ({ menuItemId: i.menuItemId, variantId: null, quantity: i.quantity })),
        this.defaultDeductionMode(),
      );
      const row = this.db.raw.prepare<[string], { created_by: string }>('SELECT created_by FROM bills WHERE id=?').get(billId);
      this.deductStock(consumptions, 'bill', billId, row!.created_by, null);
    } catch (err) {
      this.logger.error(`Stock deduction failed for bill ${e.payload.billId}: ${(err as Error).message}`);
    }
  }

  private onOrderItemCancelled(e: DomainEvent<OrderItemCancelledPayload>): void {
    try {
      const { orderItemIds, orderId } = e.payload;
      if (!orderItemIds?.length) return;
      if (this.alreadyRestored('kot', orderId)) return;
      const stmt = this.db.raw.prepare<any, any>(`
        SELECT menu_item_id AS menuItemId, variant_id AS variantId, quantity FROM order_items WHERE id IN (${orderItemIds.map(() => '?').join(',')})
      `);
      const items = stmt.all.apply(stmt, orderItemIds);
      const consumptions = this.planDeduction(
        items.map((i: any) => ({ menuItemId: i.menuItemId, variantId: i.variantId, quantity: i.quantity })),
        this.defaultDeductionMode(),
      );
      this.restoreStock(consumptions, 'kot', orderId, this.actorFor(orderId)!, false);
    } catch (err) {
      this.logger.error(`Stock restore failed for order ${e.payload.orderId}: ${(err as Error).message}`);
    }
  }

  private onBillVoided(e: { billId: string; reason?: string; voidedBy: string }): void {
    try {
      const { billId } = e;
      if (this.alreadyRestored('bill', billId)) return;
      const items = this.db.raw.prepare<[string], any>(`
        SELECT menu_item_id AS menuItemId, NULL AS variantId, quantity FROM bill_items WHERE bill_id = ?
      `).all(billId);
      const consumptions = this.planDeduction(
        items.map((i: any) => ({ menuItemId: i.menuItemId, variantId: null, quantity: i.quantity })),
        this.defaultDeductionMode(),
      );
      // a void writes the stock off (it is not returned to sellable stock)
      this.restoreStock(consumptions, 'bill', billId, e.voidedBy, true);
    } catch (err) {
      this.logger.error(`Stock write-off failed for bill ${e.billId}: ${(err as Error).message}`);
    }
  }

  private onBillRefunded(e: DomainEvent<BillRefundedPayload>): void {
    try {
      const { billId } = e.payload;
      if (this.alreadyRestored('bill', billId)) return;
      const items = this.db.raw.prepare<any, any>(`
        SELECT menu_item_id AS menuItemId, NULL AS variantId, quantity FROM bill_items WHERE bill_id = ? AND menu_item_id IS NOT NULL
      `).all(billId);
      const consumptions = this.planDeduction(
        items.map((i: any) => ({ menuItemId: i.menuItemId, variantId: null, quantity: i.quantity })),
        this.defaultDeductionMode(),
      );
      // a refund returns the items to stock (a return movement, not wastage)
      const row = this.db.raw.prepare<[string], { created_by: string }>('SELECT created_by FROM bills WHERE id=?').get(billId);
      this.restoreStock(consumptions, 'bill', billId, row!.created_by, false);
    } catch (err) {
      this.logger.error(`Stock restore failed for bill refund ${e.payload.billId}: ${(err as Error).message}`);
    }
  }

  /** Public read of inventory-related settings. */
  getInventorySettings() {
    const s = this.inventorySettings();
    return {
      inventoryEnabled: s.inventory_enabled === 1,
      lowStockAlertsEnabled: s.low_stock_alerts_enabled === 1,
      stockDeductionTiming: s.stock_deduction_timing as StockDeductionTiming,
      negativeStockPolicy: s.negative_stock_policy as NegativeStockPolicy,
      defaultDeductionMode: s.default_deduction_mode as DeductionMode,
    };
  }

  updateInventorySettings(partial: {
    inventoryEnabled?: boolean; lowStockAlertsEnabled?: boolean;
    stockDeductionTiming?: StockDeductionTiming; negativeStockPolicy?: NegativeStockPolicy;
    defaultDeductionMode?: DeductionMode;
  }): void {
    const sets: string[] = []; const params: unknown[] = [];
    const b = partial as Record<string, unknown>;
    const cols: Record<string, string> = {
      inventoryEnabled: 'inventory_enabled', lowStockAlertsEnabled: 'low_stock_alerts_enabled',
      stockDeductionTiming: 'stock_deduction_timing', negativeStockPolicy: 'negative_stock_policy', defaultDeductionMode: 'default_deduction_mode',
    };
    for (const [key, col] of Object.entries(cols)) {
      if (b[key] !== undefined) {
        sets.push(`${col}=?`);
        params.push(key === 'inventoryEnabled' || key === 'lowStockAlertsEnabled' ? (b[key] ? 1 : 0) : b[key]);
      }
    }
    if (sets.length === 0) return;
    sets.push('updated_at=?'); params.push(nowIso(), 1);
    this.db.raw.prepare(`UPDATE restaurant_settings SET ${sets.join(', ')} WHERE id=?`).run(...params);
  }

  // ─── Inventory items ──────────────────────────────────────────────────────

  listItems(activeOnly = true): InventoryItem[] {
    const sql = activeOnly
      ? 'SELECT * FROM inventory_items WHERE is_active=1 ORDER BY name'
      : 'SELECT * FROM inventory_items ORDER BY name';
    return (this.db.raw.prepare<[], ItemRow>(sql).all() as ItemRow[]).map(mapItem);
  }

  getItem(id: string): InventoryItem {
    const r = this.db.raw.prepare<[string], ItemRow>('SELECT * FROM inventory_items WHERE id=?').get(id) as ItemRow | undefined;
    if (!r) throw new NotFoundException(`Inventory item ${id} not found`);
    return mapItem(r);
  }

  createItem(input: {
    name: string; sku?: string | null; category?: string | null;
    purchaseUnit: InventoryUnit; storageUnit: InventoryUnit; recipeUnit: InventoryUnit;
    purchaseToStorage?: number; storageToRecipe?: number; minStock?: number;
    lowStockAlert?: boolean; negativeStockPolicy?: NegativeStockPolicy;
  }, actorId: string): InventoryItem {
    const name = requireString(input.name, 'name');
    const purchaseToStorage = input.purchaseToStorage ?? 1;
    const storageToRecipe = input.storageToRecipe ?? 1;
    const minStock = input.minStock ?? 0;
    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`
      INSERT INTO inventory_items(id,name,sku,category,purchase_unit,storage_unit,recipe_unit,purchase_to_storage,storage_to_recipe,min_stock,low_stock_alert,negative_stock_policy,is_active,created_at,updated_at,device_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)`).run(
      id, name, input.sku ?? null, input.category ?? null, input.purchaseUnit, input.storageUnit, input.recipeUnit,
      purchaseToStorage, storageToRecipe, minStock, input.lowStockAlert ? 1 : 0, input.negativeStockPolicy ?? this.negPolicy(), ts, ts, this.db.deviceId,
    );
    const item = this.getItem(id);
    this.events.emit('inventory.item.created', { inventoryItemId: id, name });
    return item;
  }

  updateItem(id: string, input: Partial<{
    name: string; sku: string | null; category: string | null;
    purchaseUnit: InventoryUnit; storageUnit: InventoryUnit; recipeUnit: InventoryUnit;
    purchaseToStorage: number; storageToRecipe: number; minStock: number;
    lowStockAlert: boolean; negativeStockPolicy: NegativeStockPolicy; isActive: boolean;
  }>, actorId: string): InventoryItem {
    this.getItem(id); // exists
    const sets: string[] = []; const params: unknown[] = [];
    const map: Record<string, unknown> = input as Record<string, unknown>;
    const cols: Record<string, string> = {
      name:'name', sku:'sku', category:'category', purchaseUnit:'purchase_unit', storageUnit:'storage_unit',
      recipeUnit:'recipe_unit', purchaseToStorage:'purchase_to_storage', storageToRecipe:'storage_to_recipe',
      minStock:'min_stock', lowStockAlert:'low_stock_alert', negativeStockPolicy:'negative_stock_policy', isActive:'is_active',
    };
    for (const [key, col] of Object.entries(cols)) {
      if (map[key] !== undefined) {
        sets.push(`${col}=?`);
        params.push(key === 'lowStockAlert' || key === 'isActive' ? (map[key] ? 1 : 0) : map[key]);
      }
    }
    if (sets.length === 0) return this.getItem(id);
    sets.push('updated_at=?'); params.push(nowIso(), id);
    this.db.raw.prepare(`UPDATE inventory_items SET ${sets.join(', ')} WHERE id=?`).run(...params);
    return this.getItem(id);
  }

  // ─── Unit conversions ─────────────────────────────────────────────────────

  listConversions(): UnitConversion[] {
    return (this.db.raw.prepare<[], ConversionRow>('SELECT * FROM unit_conversions ORDER BY from_unit, to_unit').all() as ConversionRow[]).map(mapConversion);
  }

  upsertConversion(fromUnit: InventoryUnit, toUnit: InventoryUnit, factor: number, actorId: string): UnitConversion {
    const f = Number(factor);
    if (!Number.isFinite(f) || f <= 0) throw new BadRequestException('factor must be a positive number');
    const existing = this.db.raw.prepare<[string, string], ConversionRow>('SELECT * FROM unit_conversions WHERE from_unit=? AND to_unit=?').get(fromUnit, toUnit) as ConversionRow | undefined;
    const id = existing?.id ?? uid();
    const ts = nowIso();
    if (existing) {
      this.db.raw.prepare('UPDATE unit_conversions SET factor=?, device_id=? WHERE id=?').run(f, this.db.deviceId, id);
    } else {
      this.db.raw.prepare('INSERT INTO unit_conversions(id,from_unit,to_unit,factor,device_id) VALUES(?,?,?,?,?)').run(id, fromUnit, toUnit, f, this.db.deviceId);
    }
    return this.getConversion(id);
  }

  private getConversion(id: string): UnitConversion {
    const r = this.db.raw.prepare<[string], ConversionRow>('SELECT * FROM unit_conversions WHERE id=?').get(id) as ConversionRow | undefined;
    if (!r) throw new NotFoundException('Unit conversion not found');
    return mapConversion(r);
  }

  // ─── Suppliers ────────────────────────────────────────────────────────────

  listSuppliers(activeOnly = true): Supplier[] {
    const sql = activeOnly ? 'SELECT * FROM suppliers WHERE is_active=1 ORDER BY name' : 'SELECT * FROM suppliers ORDER BY name';
    return (this.db.raw.prepare<[], SupplierRow>(sql).all() as SupplierRow[]).map(mapSupplier);
  }

  getSupplier(id: string): Supplier {
    const r = this.db.raw.prepare<[string], SupplierRow>('SELECT * FROM suppliers WHERE id=?').get(id) as SupplierRow | undefined;
    if (!r) throw new NotFoundException(`Supplier ${id} not found`);
    return mapSupplier(r);
  }

  createSupplier(input: { name: string; phone?: string | null; email?: string | null; gstin?: string | null; address?: string | null }, actorId: string): Supplier {
    const name = requireString(input.name, 'name');
    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`INSERT INTO suppliers(id,name,phone,email,gstin,address,is_active,created_at,updated_at,device_id) VALUES(?,?,?,?,?,?,1,?,?,?)`).run(
      id, name, input.phone ?? null, input.email ?? null, input.gstin ?? null, input.address ?? null, ts, ts, this.db.deviceId,
    );
    return this.getSupplier(id);
  }

  updateSupplier(id: string, input: Partial<Omit<Supplier, 'id'|'createdAt'|'updatedAt'|'deviceId'>>, actorId: string): Supplier {
    this.getSupplier(id);
    const sets: string[] = []; const params: unknown[] = [];
    const map: Record<string, unknown> = input as Record<string, unknown>;
    const cols: Record<string, string> = { name:'name', phone:'phone', email:'email', gstin:'gstin', address:'address', isActive:'is_active' };
    for (const [key, col] of Object.entries(cols)) {
      if (map[key] !== undefined) {
        sets.push(`${col}=?`); params.push(key === 'isActive' ? (map[key] ? 1 : 0) : map[key]);
      }
    }
    if (sets.length === 0) return this.getSupplier(id);
    sets.push('updated_at=?'); params.push(nowIso(), id);
    this.db.raw.prepare(`UPDATE suppliers SET ${sets.join(', ')} WHERE id=?`).run(...params);
    return this.getSupplier(id);
  }

  // ─── Purchases (goods received) ───────────────────────────────────────────

  listPurchases(): Purchase[] {
    const rows = (this.db.raw.prepare<[], PurchaseRow>('SELECT * FROM purchases ORDER BY purchase_date DESC, created_at DESC').all() as PurchaseRow[]);
    return rows.map(r => {
      const items = (this.db.raw.prepare<[string], PurchaseItemRow>('SELECT * FROM purchase_items WHERE purchase_id=? ORDER BY id').all(r.id) as PurchaseItemRow[]).map(mapPurchaseItem);
      return mapPurchase(r, items);
    });
  }

  getPurchase(id: string): Purchase {
    const r = this.db.raw.prepare<[string], PurchaseRow>('SELECT * FROM purchases WHERE id=?').get(id) as PurchaseRow | undefined;
    if (!r) throw new NotFoundException(`Purchase ${id} not found`);
    const items = (this.db.raw.prepare<[string], PurchaseItemRow>('SELECT * FROM purchase_items WHERE purchase_id=? ORDER BY id').all(r.id) as PurchaseItemRow[]).map(mapPurchaseItem);
    return mapPurchase(r, items);
  }

  createPurchase(input: {
    supplierId?: string | null; purchaseDate: string; invoiceNo?: string | null;
    items: { inventoryItemId: string; quantity: number; unit: InventoryUnit; unitCost: number; batchNo?: string | null; mfgDate?: string | null; expiryDate?: string | null; }[];
  }, actorId: string): Purchase {
    requireString(input.purchaseDate, 'purchaseDate');
    if (!input.items || input.items.length === 0) throw new BadRequestException('A purchase needs at least one item');
    for (const it of input.items) {
      requireUuid(it.inventoryItemId, 'inventoryItemId');
      if (!Number.isFinite(it.quantity) || it.quantity <= 0) throw new BadRequestException(`Invalid quantity for ${it.inventoryItemId}`);
      if (!Number.isFinite(it.unitCost) || it.unitCost < 0) throw new BadRequestException(`Invalid unit cost for ${it.inventoryItemId}`);
    }
    const id = uid(); const ts = nowIso();
    let total = 0;
    this.db.transaction(() => {
      const supplierId = input.supplierId || null;
      const invoiceNo = input.invoiceNo || null;
      this.db.raw.prepare(`INSERT INTO purchases(id,supplier_id,purchase_date,invoice_no,total_amount,status,received_by,notes,created_at,updated_at,device_id) VALUES(?,?,?,?,?,'received',?,NULL,?,?,?)`).run(
        id, supplierId, input.purchaseDate, invoiceNo, 0, actorId, ts, ts, this.db.deviceId,
      );
      for (const it of input.items) {
        const item = this.getItem(it.inventoryItemId);
        const qtyStorage = storageQty(this.db.raw, item, it.quantity, it.unit);
        const lineTotal = Math.round(it.unitCost * it.quantity); // unitCost per purchase unit
        total += lineTotal;
        const piId = uid();
        this.db.raw.prepare(`INSERT INTO purchase_items(id,purchase_id,inventory_item_id,inventory_item_name,quantity,unit,unit_cost,batch_no,mfg_date,expiry_date,device_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
          piId, id, it.inventoryItemId, item.name, it.quantity, it.unit, it.unitCost, it.batchNo ?? null, it.mfgDate ?? null, it.expiryDate ?? null, this.db.deviceId,
        );
        // create/update batch (FIFO by received date)
        const batchId = uid();
        const received = input.purchaseDate;
        this.db.raw.prepare(`INSERT INTO stock_batches(id,inventory_item_id,quantity,unit,cost_per_unit,batch_no,mfg_date,expiry_date,received_date,device_id) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
          batchId, it.inventoryItemId, qtyStorage, item.storageUnit, Math.round(it.unitCost / item.purchaseToStorage), it.batchNo ?? null, it.mfgDate ?? null, it.expiryDate ?? null, received, this.db.deviceId,
        );
        // movement: purchase in
        this.db.raw.prepare(`INSERT INTO stock_movements(id,inventory_item_id,type,quantity,unit,reason,reference_type,reference_id,created_by,device_id) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
          uid(), it.inventoryItemId, 'purchase', qtyStorage, item.storageUnit, `GRN ${input.invoiceNo ?? ''}`.trim() || 'Goods received', 'purchase', id, actorId, this.db.deviceId,
        );
      }
      this.db.raw.prepare('UPDATE purchases SET total_amount=?, updated_at=? WHERE id=?').run(total, ts, id);
    });
    const purchase = this.getPurchase(id);
    this.events.emit('purchase.received', { purchaseId: id, supplierId: purchase.supplierId, totalAmount: purchase.totalAmount } as PurchaseReceivedPayload);
    return purchase;
  }

  receivePurchase(id: string, actorId: string): Purchase {
    const p = this.getPurchase(id);
    if (p.status === 'received') throw new BadRequestException('Purchase already received');
    // batches/movements were created at create time for 'received'; if ordered/partial, we treat create as already receiving stock.
    // For simplicity, mark as received.
    this.db.raw.prepare('UPDATE purchases SET status=?, updated_at=? WHERE id=?').run('received', nowIso(), id);
    return this.getPurchase(id);
  }

  // ─── Stock batches / current stock ────────────────────────────────────────

  listBatches(itemId?: string): StockBatch[] {
    let sql = 'SELECT * FROM stock_batches';
    const params: unknown[] = [];
    if (itemId) { requireUuid(itemId, 'itemId'); sql += ' WHERE inventory_item_id=?'; params.push(itemId); }
    sql += ' ORDER BY received_date IS NULL, received_date, expiry_date IS NULL, expiry_date';
    return (this.db.raw.prepare<unknown[], BatchRow>(sql).all(params) as BatchRow[]).map(r => ({ ...mapBatch(r), inventoryItemName: this.getItem(r.inventory_item_id).name }));
  }

  /** Current stock in storage units per item (sum of batches minus net movements is not stored; we use batches as source of truth for on-hand). */
  currentStorageQty(itemId: string): number {
    requireUuid(itemId, 'itemId');
    const row = this.db.raw.prepare<[string], { total: number }>('SELECT COALESCE(SUM(quantity),0) AS total FROM stock_batches WHERE inventory_item_id=?').get(itemId) as { total: number };
    return Number(row.total ?? 0);
  }

  lowStockItems(): LowStockItem[] {
    const items = this.listItems().filter(i => i.lowStockAlert);
    const result: LowStockItem[] = [];
    for (const i of items) {
      const cur = this.currentStorageQty(i.id);
      if (cur <= i.minStock) result.push({ inventoryItemId: i.id, inventoryItemName: i.name, currentStock: cur, unit: i.storageUnit, minStock: i.minStock });
    }
    return result;
  }

  // ─── Stock movements / ledger ─────────────────────────────────────────────

  listMovements(itemId?: string, from?: string, to?: string): StockMovement[] {
    let sql = 'SELECT * FROM stock_movements WHERE 1=1'; const params: unknown[] = [];
    if (itemId) { requireUuid(itemId, 'itemId'); sql += ' AND inventory_item_id=?'; params.push(itemId); }
    if (from) { sql += ' AND created_at>=?'; params.push(from); }
    if (to) { sql += ' AND created_at<=?'; params.push(to); }
    sql += ' ORDER BY created_at DESC';
    const rows = (this.db.raw.prepare<unknown[], MovementRow>(sql).all(params) as MovementRow[]);
    return rows.map(r => mapMovement(r, this.getItem(r.inventory_item_id).name));
  }

  private recordMovement(txRaw: any, inventoryItemId: string, type: MovementType, qtyStorage: number, unit: InventoryUnit, reason: string | null, refType: string | null, refId: string | null, actorId: string): string {
    const id = uid();
    txRaw.prepare(`INSERT INTO stock_movements(id,inventory_item_id,type,quantity,unit,reason,reference_type,reference_id,created_by,device_id) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
      id, inventoryItemId, type, qtyStorage, unit, reason, refType, refId, actorId, this.db.deviceId,
    );
    return id;
  }

  // ─── Stock deduction for orders / bills ───────────────────────────────────

  /** Compute how much of each stock item an order (or bill) consumes, per recipe-wise or item-wise mode. */
  planDeduction(orderItems: { menuItemId: string; variantId?: string | null; addonId?: string | null; quantity: number }[], mode: DeductionMode): { itemId: string; qtyStorage: number; unit: InventoryUnit }[] {
    const consumptions = new Map<string, { qtyStorage: number; unit: InventoryUnit }>();
    const raw = this.db.raw;
    for (const oi of orderItems) {
      const menuItem = this.getMenuItem(oi.menuItemId);
      if (mode === 'item_wise') {
        // deduct the menu item itself if it is tracked as stock
        const tracked = this.listItems().find(i => i.name === menuItem.name && i.sku !== null);
        if (tracked) {
          const qtyStorage = storageQty(raw, tracked, oi.quantity, tracked.storageUnit);
          const cur = consumptions.get(tracked.id) ?? { qtyStorage: 0, unit: tracked.storageUnit };
          consumptions.set(tracked.id, { qtyStorage: cur.qtyStorage + qtyStorage, unit: tracked.storageUnit });
        }
        continue;
      }
      // recipe-wise
      const recipe = this.getRecipeFor(menuItem.id, oi.variantId ?? null, oi.addonId ?? null);
      if (!recipe) continue;
      const wastageFactor = 1 + (recipe.wastagePct / 100);
      for (const ing of recipe.ingredients) {
        const item = this.getItem(ing.inventoryItemId);
        const qtyRecipe = ing.quantity * oi.quantity * wastageFactor;
        const qtyStorage = storageQty(raw, item, qtyRecipe, ing.unit);
        const cur = consumptions.get(item.id) ?? { qtyStorage: 0, unit: item.storageUnit };
        consumptions.set(item.id, { qtyStorage: cur.qtyStorage + qtyStorage, unit: item.storageUnit });
      }
    }
    return Array.from(consumptions.entries()).map(([id, v]) => ({ itemId: id, qtyStorage: v.qtyStorage, unit: v.unit }));
  }

  private getMenuItem(id: string): { id: string; name: string } {
    const r = this.db.raw.prepare<[string], { id: string; name: string }>('SELECT id, name FROM menu_items WHERE id=?').get(id) as { id: string; name: string } | undefined;
    if (!r) throw new NotFoundException(`Menu item ${id} not found`);
    return r;
  }

  private getRecipeFor(menuItemId: string, variantId: string | null, addonId: string | null): Recipe | null {
    const rows = this.db.raw.prepare<[string], RecipeRow>('SELECT * FROM recipes WHERE menu_item_id=? AND is_active=1 ORDER BY (variant_id IS NULL) DESC, (addon_id IS NULL) DESC, updated_at DESC').all(menuItemId) as RecipeRow[];
    if (rows.length === 0) return null;
    // prefer exact variant/addon match, then fallback to item-level recipe
    let best = rows[0];
    for (const r of rows) {
      const matchVariant = (r.variant_id === variantId) || (r.variant_id === null && variantId === null);
      const matchAddon = (r.addon_id === addonId) || (r.addon_id === null && addonId === null);
      if (matchVariant && matchAddon) { best = r; break; }
    }
    const ingredients = (this.db.raw.prepare<[string], RecipeIngredientRow>('SELECT * FROM recipe_ingredients WHERE recipe_id=?').all(best.id) as RecipeIngredientRow[]).map(mapRecipeIngredient);
    return { ...mapRecipe(best, ingredients), menuItemName: this.getMenuItem(menuItemId).name };
  }

  /** Deduct stock for a set of consumed items. Returns movements created. Checks negative-stock policy. */
  deductStock(consumptions: { itemId: string; qtyStorage: number; unit: InventoryUnit }[], referenceType: string, referenceId: string, actorId: string, actorName: string | null): { movementId: string; itemId: string; qtyStorage: number }[] {
    const policy = this.negPolicy();
    const results: { movementId: string; itemId: string; qtyStorage: number }[] = [];
    const raw = this.db.raw;
    this.db.transaction(() => {
      for (const c of consumptions) {
        requireUuid(c.itemId, 'itemId');
        const item = this.getItem(c.itemId);
        if (c.qtyStorage <= 0) continue;
        const current = this.currentStorageQty(c.itemId);
        if (current < c.qtyStorage) {
          if (policy === 'block') throw new BadRequestException(`Insufficient stock for ${item.name} (have ${current.toFixed(2)} ${item.storageUnit}, need ${c.qtyStorage.toFixed(2)})`);
          if (policy === 'warn') { /* allow, go negative */ }
          // 'allow' -> go negative
        }
        const movementId = this.recordMovement(raw, c.itemId, 'usage', -Math.abs(c.qtyStorage), c.unit, `Deducted for ${referenceType} ${referenceId}`, referenceType, referenceId, actorId);
        results.push({ movementId, itemId: c.itemId, qtyStorage: c.qtyStorage });
        // emit low-stock check after
        const after = this.currentStorageQty(c.itemId);
        if (item.lowStockAlert && after <= item.minStock) {
          this.events.emit('stock.low', { inventoryItemId: c.itemId, inventoryItemName: item.name, currentStock: after, minStock: item.minStock, unit: item.storageUnit } as StockLowPayload);
        }
      }
    });
    for (const r of results) {
      const item = this.getItem(r.itemId);
      this.events.emit('stock.deducted', { inventoryItemId: r.itemId, quantity: r.qtyStorage, unit: item.storageUnit, referenceType, referenceId } as StockDeductedPayload);
    }
    return results;
  }

  /** Restore stock when an order/bill item is cancelled or refunded. */
  restoreStock(consumptions: { itemId: string; qtyStorage: number; unit: InventoryUnit }[], referenceType: string, referenceId: string, actorId: string, writeOff: boolean): void {
    const raw = this.db.raw;
    this.db.transaction(() => {
      for (const c of consumptions) {
        if (c.qtyStorage <= 0) continue;
        const item = this.getItem(c.itemId);
        const movementId = this.recordMovement(raw, c.itemId, writeOff ? 'wastage' : 'return', Math.abs(c.qtyStorage), c.unit, writeOff ? 'Written off on cancellation/refund' : `Restored on ${referenceType} cancellation/refund ${referenceId}`, referenceType, referenceId, actorId);
        if (writeOff) {
          this.events.emit('stock.wasted', { inventoryItemId: c.itemId, quantity: c.qtyStorage, unit: item.storageUnit, reason: 'Cancelled/refunded item written off' } as StockWastedPayload);
        } else {
          this.events.emit('stock.deducted', { inventoryItemId: c.itemId, quantity: -c.qtyStorage, unit: item.storageUnit, referenceType, referenceId } as StockDeductedPayload);
        }
      }
    });
  }

  // ─── Manual adjustments ───────────────────────────────────────────────────

  createAdjustment(input: { inventoryItemId: string; quantity: number; unit: InventoryUnit; reason?: string | null; type: 'add' | 'reduce' }, actorId: string, actorName: string | null): Adjustment {
    requireUuid(input.inventoryItemId, 'inventoryItemId');
    const item = this.getItem(input.inventoryItemId);
    const qtyStorage = storageQty(this.db.raw, item, input.quantity, input.unit);
    const signed = input.type === 'add' ? Math.abs(qtyStorage) : -Math.abs(qtyStorage);
    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`INSERT INTO adjustments(id,inventory_item_id,quantity,unit,reason,type,created_by,device_id) VALUES(?,?,?,?,?,?,?,?)`).run(
      id, input.inventoryItemId, signed, input.unit, input.reason ?? null, input.type, actorId, this.db.deviceId,
    );
    this.recordMovement(this.db.raw, input.inventoryItemId, 'adjustment', signed, input.unit, input.reason ?? null, 'adjustment', id, actorId);
    const r = this.db.raw.prepare<[string], AdjustmentRow>('SELECT * FROM adjustments WHERE id=?').get(id) as AdjustmentRow;
    this.events.emit('stock.adjusted', { inventoryItemId: input.inventoryItemId, quantity: signed, unit: input.unit, reason: input.reason ?? null } as StockAdjustedPayload);
    if (item.lowStockAlert) {
      const after = this.currentStorageQty(input.inventoryItemId);
      if (after <= item.minStock) this.events.emit('stock.low', { inventoryItemId: input.inventoryItemId, inventoryItemName: item.name, currentStock: after, minStock: item.minStock, unit: item.storageUnit } as StockLowPayload);
    }
    return mapAdjustment(r, item.name);
  }

  // ─── Wastage ──────────────────────────────────────────────────────────────

  createWastage(input: { inventoryItemId: string; quantity: number; unit: InventoryUnit; reason?: string | null; costPerUnit?: number }, actorId: string, actorName: string | null): WastageRecord {
    requireUuid(input.inventoryItemId, 'inventoryItemId');
    const item = this.getItem(input.inventoryItemId);
    const qtyStorage = storageQty(this.db.raw, item, input.quantity, input.unit);
    const costPerUnit = input.costPerUnit ?? 0;
    const totalCost = Math.round(costPerUnit * qtyStorage);
    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`INSERT INTO wastage_records(id,inventory_item_id,quantity,unit,reason,cost_per_unit,total_cost,created_by,device_id) VALUES(?,?,?,?,?,?,?,?,?)`).run(
      id, input.inventoryItemId, qtyStorage, input.unit, input.reason ?? null, costPerUnit, totalCost, actorId, this.db.deviceId,
    );
    this.recordMovement(this.db.raw, input.inventoryItemId, 'wastage', -Math.abs(qtyStorage), input.unit, input.reason ?? null, 'wastage', id, actorId);
    const r = this.db.raw.prepare<[string], WastageRow>('SELECT * FROM wastage_records WHERE id=?').get(id) as WastageRow;
    this.events.emit('stock.wasted', { inventoryItemId: input.inventoryItemId, quantity: qtyStorage, unit: input.unit, reason: input.reason ?? null } as StockWastedPayload);
    if (item.lowStockAlert) {
      const after = this.currentStorageQty(input.inventoryItemId);
      if (after <= item.minStock) this.events.emit('stock.low', { inventoryItemId: input.inventoryItemId, inventoryItemName: item.name, currentStock: after, minStock: item.minStock, unit: item.storageUnit } as StockLowPayload);
    }
    return mapWastage(r, item.name);
  }

  // ─── Adjustments list ─────────────────────────────────────────────────────

  listAdjustments(): Adjustment[] {
    const rows = (this.db.raw.prepare<[], AdjustmentRow>('SELECT * FROM adjustments ORDER BY created_at DESC').all() as AdjustmentRow[]);
    return rows.map(r => mapAdjustment(r, this.getItem(r.inventory_item_id).name));
  }

  // ─── Wastage list ─────────────────────────────────────────────────────────

  listWastage(): WastageRecord[] {
    const rows = (this.db.raw.prepare<[], WastageRow>('SELECT * FROM wastage_records ORDER BY created_at DESC').all() as WastageRow[]);
    return rows.map(r => mapWastage(r, this.getItem(r.inventory_item_id).name));
  }

  // ─── Stock counts ─────────────────────────────────────────────────────────

  listCounts(): StockCount[] {
    const rows = (this.db.raw.prepare<[], CountRow>('SELECT * FROM stock_counts ORDER BY count_date DESC, created_at DESC').all() as CountRow[]);
    return rows.map(r => {
      const items = (this.db.raw.prepare<[string], CountItemRow>('SELECT * FROM stock_count_items WHERE stock_count_id=? ORDER BY id').all(r.id) as CountItemRow[]).map(mapCountItem);
      const cb = this.db.raw.prepare<[string], { name: string }>('SELECT name FROM users WHERE id=?').get(r.created_by) as { name: string } | undefined;
      const ab = r.approved_by ? (this.db.raw.prepare<[string], { name: string }>('SELECT name FROM users WHERE id=?').get(r.approved_by) as { name: string } | undefined) : undefined;
      return mapCount(r, items, cb?.name ?? null, ab?.name ?? null);
    });
  }

  createCount(input: { countDate: string; notes?: string | null }, actorId: string, actorName: string | null): StockCount {
    requireString(input.countDate, 'countDate');
    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`INSERT INTO stock_counts(id,count_date,status,created_by,notes,created_at,device_id) VALUES(?,?,'draft',?,?,?,?)`).run(id, input.countDate, actorId, input.notes ?? null, ts, this.db.deviceId);
    // seed expected qty from current stock for all active items
    const items = this.listItems();
    for (const it of items) {
      const expected = this.currentStorageQty(it.id);
      this.db.raw.prepare(`INSERT INTO stock_count_items(id,stock_count_id,inventory_item_id,inventory_item_name,expected_qty,counted_qty,variance_qty,device_id) VALUES(?,?,?,?,?,NULL,NULL,?)`).run(uid(), id, it.id, it.name, expected, this.db.deviceId);
    }
    const count = this.listCounts().find(c => c.id === id)!;
    return count;
  }

  recordCountItem(stockCountId: string, inventoryItemId: string, countedQty: number, actorId: string): StockCountItem {
    requireUuid(stockCountId, 'stockCountId'); requireUuid(inventoryItemId, 'inventoryItemId');
    const ci = this.db.raw.prepare<[string, string], CountItemRow>('SELECT * FROM stock_count_items WHERE stock_count_id=? AND inventory_item_id=?').all(stockCountId, inventoryItemId) as CountItemRow[];
    if (ci.length === 0) throw new NotFoundException('Count item not in this count');
    const row = ci[0];
    const variance = countedQty - row.expected_qty;
    this.db.raw.prepare('UPDATE stock_count_items SET counted_qty=?, variance_qty=? WHERE id=?').run(countedQty, variance, row.id);
    return { ...mapCountItem(row), countedQty, varianceQty: variance };
  }

  approveCount(stockCountId: string, actorId: string, actorName: string | null): StockCount {
    const count = this.listCounts().find(c => c.id === stockCountId);
    if (!count) throw new NotFoundException(`Stock count ${stockCountId} not found`);
    if (count.status !== 'counted') throw new BadRequestException('Count must be in counted status before approval');
    this.db.transaction(() => {
      this.db.raw.prepare('UPDATE stock_counts SET status=?, approved_by=?, approved_at=? WHERE id=?').run('approved', actorId, nowIso(), stockCountId);
      for (const it of count.items) {
        if (it.countedQty === null) continue;
        const variance = it.varianceQty ?? 0;
        if (variance !== 0) {
          const item = this.getItem(it.inventoryItemId);
          // positive variance = found more (add), negative = found less (reduce)
          const movementType: MovementType = variance > 0 ? 'adjustment' : 'adjustment';
          this.recordMovement(this.db.raw, it.inventoryItemId, movementType, variance, item.storageUnit, `Stock count ${stockCountId}: ${variance > 0 ? 'surplus' : 'shortfall'}`, 'stock_count', stockCountId, actorId);
        }
      }
    });
    return this.listCounts().find(c => c.id === stockCountId)!;
  }

  // ─── Day-end inventory report ─────────────────────────────────────────────

  dayReport(fromDate: string, toDate: string): InventoryDayReportRow[] {
    requireString(fromDate, 'fromDate'); requireString(toDate, 'toDate');
    const items = this.listItems();
    const result: InventoryDayReportRow[] = [];
    const raw = this.db.raw;
    for (const it of items) {
      const opening = this.storageQtyAt(raw, it.id, fromDate);
      const purchases = this.sumMovements(raw, it.id, 'purchase', fromDate, toDate);
      const used = -Math.min(0, this.sumMovements(raw, it.id, 'usage', fromDate, toDate));
      const wasted = -Math.min(0, this.sumMovements(raw, it.id, 'wastage', fromDate, toDate));
      const adjusted = this.sumMovements(raw, it.id, 'adjustment', fromDate, toDate);
      const returns = this.sumMovements(raw, it.id, 'return', fromDate, toDate);
      const closing = opening + purchases - used - wasted + adjusted + returns;
      // expected vs counted: latest approved count in window
      let expectedVsCounted: number | null = null;
      const counts = this.db.raw.prepare<[string, string, string], CountRow>('SELECT * FROM stock_counts WHERE status=? AND count_date>=? AND count_date<=? ORDER BY count_date DESC LIMIT 1').all('approved', fromDate, toDate) as CountRow[];
      if (counts.length > 0) {
        const ci = this.db.raw.prepare<[string, string], CountItemRow>('SELECT * FROM stock_count_items WHERE stock_count_id=? AND inventory_item_id=?').all(counts[0].id, it.id) as CountItemRow[];
        if (ci.length > 0 && ci[0].counted_qty !== null) expectedVsCounted = ci[0].expected_qty - ci[0].counted_qty;
      }
      const costPerUnit = this.latestCost(raw, it.id);
      const variancePaise = Math.round(Math.abs(expectedVsCounted ?? 0) * costPerUnit);
      result.push({ inventoryItemId: it.id, inventoryItemName: it.name, unit: it.storageUnit, openingStock: opening, purchases, used, wasted, adjusted, closingStock: closing, expectedVsCounted, variancePaise });
    }
    return result;
  }

  private storageQtyAt(raw: Database.Database, itemId: string, atDate: string): number {
    // batches received on/before atDate minus usage/wastage/adjustment before atDate (approx opening)
    const b = raw.prepare<[string, string], { total: number }>('SELECT COALESCE(SUM(quantity),0) AS total FROM stock_batches WHERE inventory_item_id=? AND (received_date IS NULL OR received_date<=?)').all(itemId, atDate) as { total: number }[];
    const received = Number((b[0] ?? { total: 0 }).total ?? 0);
    const out = -Math.min(0, this.sumMovements(raw, itemId, 'usage', '1970-01-01', atDate));
    const waste = -Math.min(0, this.sumMovements(raw, itemId, 'wastage', '1970-01-01', atDate));
    const adj = this.sumMovements(raw, itemId, 'adjustment', '1970-01-01', atDate);
    const ret = this.sumMovements(raw, itemId, 'return', '1970-01-01', atDate);
    return received - out - waste + adj + ret;
  }

  private sumMovements(raw: Database.Database, itemId: string, type: MovementType, from: string, to: string): number {
    const row = raw.prepare<[string, string, string, string], { total: number }>('SELECT COALESCE(SUM(quantity),0) AS total FROM stock_movements WHERE inventory_item_id=? AND type=? AND created_at>=? AND created_at<=?').all(itemId, type, from, to) as { total: number }[];
    return Number((row[0] ?? { total: 0 }).total ?? 0);
  }

  private latestCost(raw: Database.Database, itemId: string): number {
    const row = raw.prepare<[string], { cost: number }>('SELECT cost_per_unit AS cost FROM stock_batches WHERE inventory_item_id=? ORDER BY received_date IS NULL, received_date DESC LIMIT 1').get(itemId) as { cost: number } | undefined;
    return Number((row ?? { cost: 0 }).cost ?? 0);
  }

  // ─── Recipes ──────────────────────────────────────────────────────────────

  listRecipes(): Recipe[] {
    const rows = (this.db.raw.prepare<[], RecipeRow>('SELECT * FROM recipes WHERE is_active=1 ORDER BY updated_at DESC').all() as RecipeRow[]);
    return rows.map(r => {
      const ingredients = (this.db.raw.prepare<[string], RecipeIngredientRow>('SELECT * FROM recipe_ingredients WHERE recipe_id=? ORDER BY id').all(r.id) as RecipeIngredientRow[]).map(mapRecipeIngredient);
      return { ...mapRecipe(r, ingredients), menuItemName: this.getMenuItem(r.menu_item_id).name };
    });
  }

  getRecipe(id: string): Recipe {
    const r = this.db.raw.prepare<[string], RecipeRow>('SELECT * FROM recipes WHERE id=?').get(id) as RecipeRow | undefined;
    if (!r) throw new NotFoundException(`Recipe ${id} not found`);
    const ingredients = (this.db.raw.prepare<[string], RecipeIngredientRow>('SELECT * FROM recipe_ingredients WHERE recipe_id=? ORDER BY id').all(r.id) as RecipeIngredientRow[]).map(mapRecipeIngredient);
    return { ...mapRecipe(r, ingredients), menuItemName: this.getMenuItem(r.menu_item_id).name };
  }

  createRecipe(input: {
    menuItemId: string; variantId?: string | null; addonId?: string | null;
    deductionMode: DeductionMode; yieldQty?: number; yieldUnit?: InventoryUnit; wastagePct?: number;
    ingredients: { inventoryItemId: string; quantity: number; unit: InventoryUnit }[];
  }, actorId: string): Recipe {
    requireUuid(input.menuItemId, 'menuItemId');
    this.getMenuItem(input.menuItemId);
    if (input.variantId) requireUuid(input.variantId, 'variantId');
    if (input.addonId) requireUuid(input.addonId, 'addonId');
    if (!input.ingredients || input.ingredients.length === 0) throw new BadRequestException('A recipe needs at least one ingredient');
    for (const ing of input.ingredients) {
      requireUuid(ing.inventoryItemId, 'inventoryItemId');
      if (!Number.isFinite(ing.quantity) || ing.quantity <= 0) throw new BadRequestException(`Invalid ingredient quantity for ${ing.inventoryItemId}`);
    }
    const id = uid(); const ts = nowIso();
    this.db.raw.prepare(`INSERT INTO recipes(id,menu_item_id,variant_id,addon_id,deduction_mode,yield_qty,yield_unit,wastage_pct,is_active,created_at,updated_at,device_id) VALUES(?,?,?,?,?,?,?,?,1,?,?,?)`).run(
      id, input.menuItemId, input.variantId ?? null, input.addonId ?? null, input.deductionMode, input.yieldQty ?? 1, input.yieldUnit ?? 'piece', input.wastagePct ?? 0, ts, ts, this.db.deviceId,
    );
    for (const ing of input.ingredients) {
      const item = this.getItem(ing.inventoryItemId);
      this.db.raw.prepare(`INSERT INTO recipe_ingredients(id,recipe_id,inventory_item_id,inventory_item_name,quantity,unit,device_id) VALUES(?,?,?,?,?,?,?)`).run(
        uid(), id, ing.inventoryItemId, item.name, ing.quantity, ing.unit, this.db.deviceId,
      );
    }
    return this.getRecipe(id);
  }

  updateRecipe(id: string, input: Partial<{
    deductionMode: DeductionMode; yieldQty: number; yieldUnit: InventoryUnit; wastagePct: number; isActive: boolean;
    ingredients: { inventoryItemId: string; quantity: number; unit: InventoryUnit }[];
  }>, actorId: string): Recipe {
    this.getRecipe(id);
    const sets: string[] = []; const params: unknown[] = [];
    const map: Record<string, unknown> = input as Record<string, unknown>;
    const cols: Record<string, string> = { deductionMode:'deduction_mode', yieldQty:'yield_qty', yieldUnit:'yield_unit', wastagePct:'wastage_pct', isActive:'is_active' };
    for (const [key, col] of Object.entries(cols)) {
      if (map[key] !== undefined) { sets.push(`${col}=?`); params.push(key === 'isActive' ? (map[key] ? 1 : 0) : map[key]); }
    }
    if (sets.length === 0) return this.getRecipe(id);
    sets.push('updated_at=?'); params.push(nowIso(), id);
    this.db.raw.prepare(`UPDATE recipes SET ${sets.join(', ')} WHERE id=?`).run(...params);
    if (input.ingredients) {
      this.db.raw.prepare('DELETE FROM recipe_ingredients WHERE recipe_id=?').run(id);
      for (const ing of input.ingredients) {
        requireUuid(ing.inventoryItemId, 'inventoryItemId');
        const item = this.getItem(ing.inventoryItemId);
        if (!Number.isFinite(ing.quantity) || ing.quantity <= 0) throw new BadRequestException(`Invalid ingredient quantity for ${ing.inventoryItemId}`);
        this.db.raw.prepare(`INSERT INTO recipe_ingredients(id,recipe_id,inventory_item_id,inventory_item_name,quantity,unit,device_id) VALUES(?,?,?,?,?,?,?)`).run(
          uid(), id, ing.inventoryItemId, item.name, ing.quantity, ing.unit, this.db.deviceId,
        );
      }
    }
    return this.getRecipe(id);
  }

  // ─── Stock reservations (concurrency-safe) ────────────────────────────────

  reserveStock(itemId: string, qtyStorage: number, unit: InventoryUnit, referenceType: string, referenceId: string, ttlSeconds: number, actorId: string): string {
    requireUuid(itemId, 'itemId');
    if (!Number.isFinite(qtyStorage) || qtyStorage <= 0) throw new BadRequestException('reservation quantity must be positive');
    const item = this.getItem(itemId);
    const policy = this.negPolicy();
    const current = this.currentStorageQty(itemId);
    // subtract existing non-expired reservations for this item
    const reserved = this.db.raw.prepare<[string, string], { total: number }>('SELECT COALESCE(SUM(quantity),0) AS total FROM stock_reservations WHERE inventory_item_id=? AND (expires_at IS NULL OR expires_at>?)').all(itemId, nowIso()) as { total: number }[];
    const available = current - Number((reserved[0] ?? { total: 0 }).total ?? 0);
    if (available < qtyStorage) {
      if (policy === 'block') throw new BadRequestException(`Insufficient stock for ${item.name} to reserve`);
    }
    const id = uid(); const expires = new Date(Date.now() + ttlSeconds * 1000).toISOString();
    this.db.raw.prepare(`INSERT INTO stock_reservations(id,inventory_item_id,quantity,unit,reference_type,reference_id,expires_at,device_id) VALUES(?,?,?,?,?,?,?,?)`).run(id, itemId, qtyStorage, unit, referenceType, referenceId, expires, this.db.deviceId);
    return id;
  }

  releaseStock(reservationId: string): void {
    requireUuid(reservationId, 'reservationId');
    this.db.raw.prepare('DELETE FROM stock_reservations WHERE id=?').run(reservationId);
  }

  // ─── Notifications (for WhatsApp bridge to consume) ───────────────────────

  pendingLowStockAlerts(): LowStockItem[] {
    return this.lowStockItems();
  }
}
