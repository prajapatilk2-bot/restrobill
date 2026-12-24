import { Injectable, OnApplicationBootstrap, Logger } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import type { RestaurantSettings } from '@restrobill/shared';

interface SettingsRow {
  restaurant_name: string;
  address: string;
  phone: string;
  gstin: string;
  cgst_rate: number;
  sgst_rate: number;
  service_charge_rate: number;
  cashier_discount_max_bps: number;
  upi_id: string;
  upi_name: string;
  currency: string;
  timezone: string;
  financial_year_start: string;
  printer_type: string;
  printer_host: string;
  printer_port: number;
  printer_width: number;
  printer_name: string;
  updated_at: string;
  attendance_accuracy_meters: number;
  attendance_gps_required: number;
  overtime_approval_required: number;
  whatsapp_on_shift_change: number;
}

const COL_MAP: Record<keyof Omit<RestaurantSettings, 'deviceId' | 'currency'>, string> = {
  restaurantName: 'restaurant_name',
  address: 'address',
  phone: 'phone',
  gstin: 'gstin',
  cgstRate: 'cgst_rate',
  sgstRate: 'sgst_rate',
  serviceChargeRate: 'service_charge_rate',
  cashierDiscountMaxBps: 'cashier_discount_max_bps',
  upiId: 'upi_id',
  upiName: 'upi_name',
  timezone: 'timezone',
  financialYearStart: 'financial_year_start',
  printerType: 'printer_type',
  printerHost: 'printer_host',
  printerPort: 'printer_port',
  printerWidth: 'printer_width',
  printerName: 'printer_name',
  attendanceAccuracyMeters: 'attendance_accuracy_meters',
  attendanceGpsRequired: 'attendance_gps_required',
  overtimeApprovalRequired: 'overtime_approval_required',
  whatsappOnShiftChange: 'whatsapp_on_shift_change',
};

@Injectable()
export class SettingsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SettingsService.name);
  private cache: RestaurantSettings | null = null;

  constructor(private readonly db: DatabaseService) {}

  onApplicationBootstrap(): void {
    this.get(); // warm cache after all modules initialized
  }

  get(): RestaurantSettings {
    if (this.cache) return this.cache;
    const row = this.db.raw
      .prepare('SELECT * FROM restaurant_settings WHERE id = 1')
      .get() as SettingsRow | undefined;
    if (!row) throw new Error('Settings row missing – migrations not run?');
    this.cache = this.map(row);
    return this.cache;
  }

  /** Forget the remembered settings (they are read again on the next use). Used after the standby copy changes them. */
  invalidate(): void { this.cache = null; }

  update(partial: Partial<Omit<RestaurantSettings, 'deviceId' | 'currency'>>): RestaurantSettings {
    this.cache = null;

    const setClauses: string[] = [];
    const params: unknown[] = [];

    for (const [key, col] of Object.entries(COL_MAP)) {
      const val = (partial as Record<string, unknown>)[key];
      if (val !== undefined) {
        setClauses.push(`${col} = ?`);
        params.push(val);
      }
    }

    if (setClauses.length === 0) return this.get();

    setClauses.push('updated_at = ?');
    params.push(new Date().toISOString());
    params.push(1); // WHERE id = 1

    this.db.raw
      .prepare(`UPDATE restaurant_settings SET ${setClauses.join(', ')} WHERE id = ?`)
      .run(...params);

    this.logger.log('Settings updated');
    return this.get();
  }

  private map(row: SettingsRow): RestaurantSettings {
    return {
      restaurantName: row.restaurant_name,
      address: row.address,
      phone: row.phone,
      gstin: row.gstin,
      cgstRate: row.cgst_rate,
      sgstRate: row.sgst_rate,
      serviceChargeRate: row.service_charge_rate,
      cashierDiscountMaxBps: row.cashier_discount_max_bps ?? 2000,
      upiId: row.upi_id,
      upiName: row.upi_name,
      currency: 'INR',
      timezone: row.timezone,
      financialYearStart: row.financial_year_start,
      printerType: row.printer_type as 'network' | 'usb',
      printerHost: row.printer_host,
      printerPort: row.printer_port,
      printerWidth: row.printer_width,
      printerName: row.printer_name ?? '',
      deviceId: this.db.deviceId,
      attendanceAccuracyMeters: row.attendance_accuracy_meters ?? 100,
      attendanceGpsRequired: (row.attendance_gps_required ?? 1) === 1,
      overtimeApprovalRequired: (row.overtime_approval_required ?? 1) === 1,
      whatsappOnShiftChange: (row.whatsapp_on_shift_change ?? 0) === 1,
    };
  }
}
