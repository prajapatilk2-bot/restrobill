import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { DatabaseService } from '../../database/database.service';
import { EventsService } from '../events/events.service';
import type {
  MenuCategory,
  MenuItem,
  MenuVariant,
  MenuAddon,
} from '@restrobill/shared';

// ─── Row types ───────────────────────────────────────────────────────────────

interface CategoryRow {
  id: string; name: string; sort_order: number; is_active: number; created_at: string; device_id: string;
}
interface ItemRow {
  id: string; category_id: string; name: string; description: string | null;
  base_price: number; is_veg: number; is_available: number; has_variants: number;
  cgst_rate: number; sgst_rate: number; sort_order: number;
  archived_at: string | null; created_at: string; device_id: string;
}
interface VariantRow { id: string; item_id: string; name: string; price_delta: number; device_id: string; }
interface AddonRow  { id: string; item_id: string; name: string; price: number;      device_id: string; }

@Injectable()
export class MenuService {
  private readonly logger = new Logger(MenuService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
  ) {}

  // ─── Categories ───────────────────────────────────────────────────────────

  listCategories(): MenuCategory[] {
    return (
      this.db.raw.prepare<[], CategoryRow>(
        'SELECT * FROM menu_categories ORDER BY sort_order, name',
      ).all() as CategoryRow[]
    ).map(this.mapCategory);
  }

  private cleanCategoryName(name: unknown): string {
    const n = typeof name === 'string' ? name.trim() : '';
    if (n.length < 1 || n.length > 60) throw new BadRequestException('Category name must be 1 to 60 characters');
    return n;
  }

  private assertCategoryNameFree(name: string, exceptId?: string): void {
    const clash = this.db.raw
      .prepare<[string], { id: string }>('SELECT id FROM menu_categories WHERE lower(name)=lower(?)')
      .all(name) as { id: string }[];
    if (clash.some((c) => c.id !== exceptId)) throw new ConflictException(`A category named "${name}" already exists`);
  }

  createCategory(nameRaw: string, sortOrder?: number): MenuCategory {
    const name = this.cleanCategoryName(nameRaw);
    this.assertCategoryNameFree(name);
    const order = sortOrder ?? ((this.db.raw.prepare<[], { m: number | null }>('SELECT MAX(sort_order) m FROM menu_categories').get() as { m: number | null }).m ?? -1) + 1;
    const id = crypto.randomUUID();
    this.db.raw
      .prepare(`INSERT INTO menu_categories(id,name,sort_order,device_id) VALUES(?,?,?,?)`)
      .run(id, name, order, this.db.deviceId);
    return this.mapCategory(
      this.db.raw.prepare<[string], CategoryRow>('SELECT * FROM menu_categories WHERE id=?').get(id) as CategoryRow,
    );
  }

  /** Rename and/or re-order/hide a category. Anything not given stays as it was. */
  updateCategory(id: string, patch: { name?: string; sortOrder?: number; isActive?: boolean }): MenuCategory {
    const current = this.db.raw.prepare<[string], CategoryRow>('SELECT * FROM menu_categories WHERE id=?').get(id) as CategoryRow | undefined;
    if (!current) throw new NotFoundException('Category not found');
    const name = patch.name === undefined ? current.name : this.cleanCategoryName(patch.name);
    if (patch.name !== undefined) this.assertCategoryNameFree(name, id);
    const sortOrder = patch.sortOrder ?? current.sort_order;
    const isActive = patch.isActive === undefined ? current.is_active : patch.isActive ? 1 : 0;
    this.db.raw
      .prepare(`UPDATE menu_categories SET name=?,sort_order=?,is_active=? WHERE id=?`)
      .run(name, sortOrder, isActive, id);
    return this.mapCategory(
      this.db.raw.prepare<[string], CategoryRow>('SELECT * FROM menu_categories WHERE id=?').get(id) as CategoryRow,
    );
  }

  // ─── Items ────────────────────────────────────────────────────────────────

  listItems(includeArchived = false): MenuItem[] {
    const rows = (
      this.db.raw
        .prepare<[], ItemRow>(
          includeArchived
            ? 'SELECT * FROM menu_items ORDER BY sort_order, name'
            : 'SELECT * FROM menu_items WHERE archived_at IS NULL ORDER BY sort_order, name',
        )
        .all() as ItemRow[]
    );
    return rows.map((r) => this.mapItem(r));
  }

  getItem(id: string): MenuItem {
    const row = this.db.raw
      .prepare<[string], ItemRow>('SELECT * FROM menu_items WHERE id=?')
      .get(id) as ItemRow | undefined;
    if (!row) throw new NotFoundException(`Item ${id} not found`);
    return this.mapItem(row);
  }

  createItem(data: {
    categoryId: string; name: string; description?: string;
    basePrice: number; isVeg: boolean; cgstRate: number; sgstRate: number; sortOrder?: number;
  }): MenuItem {
    const id = crypto.randomUUID();
    this.db.raw
      .prepare(
        `INSERT INTO menu_items(id,category_id,name,description,base_price,is_veg,
         cgst_rate,sgst_rate,sort_order,device_id)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id, data.categoryId, data.name, data.description ?? null,
        data.basePrice, data.isVeg ? 1 : 0,
        data.cgstRate, data.sgstRate, data.sortOrder ?? 0, this.db.deviceId,
      );
    this.events.emit('menu.item_updated', { itemId: id, action: 'created' });
    return this.getItem(id);
  }

  updateItem(id: string, data: Partial<{
    categoryId: string; name: string; description: string | null;
    basePrice: number; isVeg: boolean; isAvailable: boolean;
    cgstRate: number; sgstRate: number; sortOrder: number;
  }>): MenuItem {
    const item = this.getItem(id); // ensure exists

    const cols: string[] = [];
    const vals: unknown[] = [];

    if (data.categoryId !== undefined) { cols.push('category_id=?'); vals.push(data.categoryId); }
    if (data.name       !== undefined) { cols.push('name=?');        vals.push(data.name); }
    if (data.description !== undefined) { cols.push('description=?');vals.push(data.description); }
    if (data.basePrice  !== undefined) { cols.push('base_price=?');  vals.push(data.basePrice); }
    if (data.isVeg      !== undefined) { cols.push('is_veg=?');      vals.push(data.isVeg ? 1 : 0); }
    if (data.isAvailable !== undefined){ cols.push('is_available=?');vals.push(data.isAvailable ? 1 : 0); }
    if (data.cgstRate   !== undefined) { cols.push('cgst_rate=?');   vals.push(data.cgstRate); }
    if (data.sgstRate   !== undefined) { cols.push('sgst_rate=?');   vals.push(data.sgstRate); }
    if (data.sortOrder  !== undefined) { cols.push('sort_order=?');  vals.push(data.sortOrder); }

    if (cols.length) {
      vals.push(id);
      this.db.raw.prepare(`UPDATE menu_items SET ${cols.join(',')} WHERE id=?`).run(...vals);
      this.events.emit('menu.item_updated', { itemId: id, action: 'updated' });
    }

    void item; // used for existence check
    return this.getItem(id);
  }

  archiveItem(id: string): void {
    this.getItem(id); // ensure exists
    this.db.raw
      .prepare(`UPDATE menu_items SET archived_at=? WHERE id=?`)
      .run(new Date().toISOString(), id);
    this.events.emit('menu.item_updated', { itemId: id, action: 'archived' });
  }

  unarchiveItem(id: string): void {
    this.db.raw.prepare(`UPDATE menu_items SET archived_at=NULL WHERE id=?`).run(id);
  }

  // ─── Variants ─────────────────────────────────────────────────────────────

  createVariant(itemId: string, name: string, priceDelta: number): MenuVariant {
    const id = crypto.randomUUID();
    this.db.raw
      .prepare(`INSERT INTO menu_variants(id,item_id,name,price_delta,device_id) VALUES(?,?,?,?,?)`)
      .run(id, itemId, name, priceDelta, this.db.deviceId);
    // mark item as having variants
    this.db.raw.prepare(`UPDATE menu_items SET has_variants=1 WHERE id=?`).run(itemId);
    return { id, itemId, name, priceDelta };
  }

  updateVariant(id: string, name: string, priceDelta: number): MenuVariant {
    const row = this.db.raw
      .prepare<[string], VariantRow>('SELECT * FROM menu_variants WHERE id=?')
      .get(id) as VariantRow | undefined;
    if (!row) throw new NotFoundException('Variant not found');
    this.db.raw.prepare(`UPDATE menu_variants SET name=?,price_delta=? WHERE id=?`).run(name, priceDelta, id);
    return { id, itemId: row.item_id, name, priceDelta };
  }

  deleteVariant(id: string): void {
    const row = this.db.raw
      .prepare<[string], VariantRow>('SELECT * FROM menu_variants WHERE id=?')
      .get(id) as VariantRow | undefined;
    if (!row) throw new NotFoundException('Variant not found');
    this.db.raw.prepare('DELETE FROM menu_variants WHERE id=?').run(id);
    const remaining = (this.db.raw.prepare<[string], VariantRow>('SELECT id FROM menu_variants WHERE item_id=?').all(row.item_id) as VariantRow[]).length;
    if (remaining === 0) {
      this.db.raw.prepare(`UPDATE menu_items SET has_variants=0 WHERE id=?`).run(row.item_id);
    }
  }

  // ─── Add-ons ──────────────────────────────────────────────────────────────

  createAddon(itemId: string, name: string, price: number): MenuAddon {
    const id = crypto.randomUUID();
    this.db.raw
      .prepare(`INSERT INTO menu_addons(id,item_id,name,price,device_id) VALUES(?,?,?,?,?)`)
      .run(id, itemId, name, price, this.db.deviceId);
    return { id, itemId, name, price };
  }

  updateAddon(id: string, name: string, price: number): MenuAddon {
    const row = this.db.raw.prepare<[string], AddonRow>('SELECT * FROM menu_addons WHERE id=?').get(id) as AddonRow | undefined;
    if (!row) throw new NotFoundException('Add-on not found');
    this.db.raw.prepare(`UPDATE menu_addons SET name=?,price=? WHERE id=?`).run(name, price, id);
    return { id, itemId: row.item_id, name, price };
  }

  deleteAddon(id: string): void {
    this.db.raw.prepare('DELETE FROM menu_addons WHERE id=?').run(id);
  }

  // ─── CSV import ───────────────────────────────────────────────────────────
  // Expected columns: category, name, price_rupees, is_veg, cgst_rate, sgst_rate, description
  async csvImport(csv: string): Promise<{ imported: number; errors: string[] }> {
    const { parse } = await import('csv-parse/sync');
    let rows: Record<string, string>[];
    try {
      rows = parse(csv.replace(/^\uFEFF/, ''), { columns: true, skip_empty_lines: true, trim: true }) as Record<string, string>[];
    } catch (err) {
      throw new BadRequestException(`The CSV file could not be read: ${(err as Error).message}`);
    }

    let imported = 0;
    const errors: string[] = [];

    const catCache = new Map<string, string>();

    for (const [i, row] of rows.entries()) {
      try {
        const catName = row['category']?.trim();
        if (!catName) throw new Error('Missing category');
        const itemName = row['name']?.trim();
        if (!itemName) throw new Error('Missing name');
        const priceRupees = parseFloat(row['price_rupees'] ?? '0');
        if (isNaN(priceRupees)) throw new Error('Invalid price_rupees');
        const basePrice = Math.round(priceRupees * 100); // paise
        const isVeg = (row['is_veg'] ?? '1').trim() !== '0';
        const cgstRate = Math.round(parseFloat(row['cgst_rate'] ?? '2.5') * 100);
        const sgstRate = Math.round(parseFloat(row['sgst_rate'] ?? '2.5') * 100);
        const description = row['description']?.trim() || undefined;

        // Get or create category
        if (!catCache.has(catName)) {
          const existing = this.listCategories().find((c) => c.name === catName);
          if (existing) {
            catCache.set(catName, existing.id);
          } else {
            catCache.set(catName, this.createCategory(catName).id);
          }
        }
        const categoryId = catCache.get(catName)!;

        this.createItem({ categoryId, name: itemName, description, basePrice, isVeg, cgstRate, sgstRate });
        imported++;
      } catch (err) {
        errors.push(`Row ${i + 2}: ${(err as Error).message}`);
      }
    }

    return { imported, errors };
  }

  // ─── Mappers ─────────────────────────────────────────────────────────────

  private mapCategory(row: CategoryRow): MenuCategory {
    return {
      id: row.id,
      name: row.name,
      sortOrder: row.sort_order,
      isActive: Boolean(row.is_active),
      createdAt: row.created_at,
    };
  }

  private mapItem(row: ItemRow): MenuItem {
    const variants = (
      this.db.raw
        .prepare<[string], VariantRow>('SELECT * FROM menu_variants WHERE item_id=?')
        .all(row.id) as VariantRow[]
    ).map((v): MenuVariant => ({ id: v.id, itemId: v.item_id, name: v.name, priceDelta: v.price_delta }));

    const addons = (
      this.db.raw
        .prepare<[string], AddonRow>('SELECT * FROM menu_addons WHERE item_id=?')
        .all(row.id) as AddonRow[]
    ).map((a): MenuAddon => ({ id: a.id, itemId: a.item_id, name: a.name, price: a.price }));

    const catRow = this.db.raw
      .prepare<[string], CategoryRow>('SELECT * FROM menu_categories WHERE id=?')
      .get(row.category_id) as CategoryRow | undefined;

    return {
      id: row.id,
      categoryId: row.category_id,
      categoryName: catRow?.name ?? '',
      name: row.name,
      description: row.description,
      basePrice: row.base_price,
      isVeg: Boolean(row.is_veg),
      isAvailable: Boolean(row.is_available),
      hasVariants: Boolean(row.has_variants),
      cgstRate: row.cgst_rate,
      sgstRate: row.sgst_rate,
      sortOrder: row.sort_order,
      archivedAt: row.archived_at,
      createdAt: row.created_at,
      variants,
      addons,
    };
  }
}
