/**
 * Records added after stage D that follow the full cloud rules: kept in PostgreSQL, copied to the shop PC, handed back
 * after an emergency. One line here (plus coreTriggers in the migration) is all a new table needs.
 *
 * merge = what the cloud does when the shop PC hands the record back:
 *   append  - only ever added; the same id is stored once and never changed
 *   once    - added; afterwards only the listed "decision" columns may be filled in, once (pending -> approved)
 *   edit    - a difference is shown to the owner on the Conflicts screen, never merged silently
 */
export interface CoreEntity {
  type: string;
  table: string;
  merge: 'append' | 'once' | 'edit';
  /** plain words for the Conflicts screen */
  label: string;
  /** for merge: 'once' */
  status?: { column: string; open: string; fill: string[] };
}

export const CORE_ENTITIES: readonly CoreEntity[] = [
  { type: 'role', table: 'roles', merge: 'edit', label: 'role' },
  { type: 'app_config', table: 'app_config', merge: 'edit', label: 'rule or setting' },
  { type: 'salary', table: 'staff_salaries', merge: 'edit', label: 'salary' },
  { type: 'salary_request', table: 'salary_requests', merge: 'once', label: 'salary request', status: { column: 'status', open: 'pending', fill: ['decided_by', 'decided_at', 'note'] } },
  { type: 'approval', table: 'approvals', merge: 'once', label: 'approval', status: { column: 'status', open: 'pending', fill: ['decided_by', 'decided_at', 'note', 'used_at'] } },
  { type: 'audit', table: 'audit_log', merge: 'append', label: 'audit entry' },
  // phase 2
  { type: 'refund', table: 'refunds', merge: 'append', label: 'refund (credit note)' },
  { type: 'offer', table: 'offers', merge: 'edit', label: 'offer' },
  { type: 'offer_usage', table: 'offer_usages', merge: 'append', label: 'use of an offer' },
  { type: 'cash_day', table: 'cash_days', merge: 'edit', label: 'day-end cash count' },
  // phase 3
  {
    type: 'kot_change_request', table: 'kot_change_requests', merge: 'once', label: 'waiter request to change an order',
    status: { column: 'status', open: 'pending', fill: ['decided_by', 'decided_at', 'decision_note'] },
  },
  // phase 4: a hold is added once and lifted once; an expense is added once and approved once; a cancelled expense is
  // a separate record, so nothing is ever edited
  { type: 'hold', table: 'holds', merge: 'once', label: 'hold on a table or service', status: { column: 'status', open: 'active', fill: ['released_by', 'released_at', 'release_note'] } },
  { type: 'expense', table: 'expenses', merge: 'once', label: 'expense', status: { column: 'status', open: 'pending', fill: ['decided_by', 'decided_at', 'decision_note'] } },
  { type: 'expense_void', table: 'expense_voids', merge: 'append', label: 'cancelled expense' },
  { type: 'expense_recurring', table: 'expense_recurring', merge: 'once', label: 'repeating expense', status: { column: 'status', open: 'active', fill: ['stopped_by', 'stopped_at'] } },
  // phase 5: inventory (stock movements are handed back exactly once; each is only ever added)
  { type: 'inventory_item', table: 'inventory_items', merge: 'edit', label: 'stock item' },
  { type: 'unit_conversion', table: 'unit_conversions', merge: 'edit', label: 'unit conversion' },
  { type: 'supplier', table: 'suppliers', merge: 'edit', label: 'supplier' },
  { type: 'purchase', table: 'purchases', merge: 'append', label: 'purchase' },
  { type: 'purchase_item', table: 'purchase_items', merge: 'append', label: 'purchase line' },
  { type: 'stock_batch', table: 'stock_batches', merge: 'append', label: 'stock batch' },
  { type: 'stock_movement', table: 'stock_movements', merge: 'append', label: 'stock movement' },
  { type: 'stock_count', table: 'stock_counts', merge: 'append', label: 'stock count' },
  { type: 'stock_count_item', table: 'stock_count_items', merge: 'append', label: 'stock count line' },
  { type: 'adjustment', table: 'adjustments', merge: 'append', label: 'stock adjustment' },
  { type: 'wastage_record', table: 'wastage_records', merge: 'append', label: 'wastage record' },
  { type: 'recipe', table: 'recipes', merge: 'edit', label: 'recipe' },
  { type: 'recipe_ingredient', table: 'recipe_ingredients', merge: 'append', label: 'recipe ingredient' },
  { type: 'stock_reservation', table: 'stock_reservations', merge: 'append', label: 'stock reservation' },
  // phase 6: staff shifts and attendance
  { type: 'shift_template', table: 'shift_templates', merge: 'edit', label: 'shift template' },
  { type: 'shift_assignment', table: 'shift_assignments', merge: 'append', label: 'shift assignment' },
  { type: 'location', table: 'locations', merge: 'edit', label: 'location' },
  { type: 'qr_code', table: 'qr_codes', merge: 'edit', label: 'QR code' },
  { type: 'punch', table: 'punches', merge: 'append', label: 'punch' },
  { type: 'overtime', table: 'overtime', merge: 'append', label: 'overtime' },
  { type: 'leave_type', table: 'leave_types', merge: 'edit', label: 'leave type' },
  { type: 'manual_attendance', table: 'manual_attendance', merge: 'append', label: 'manual attendance' },
  { type: 'attendance_alert', table: 'attendance_alerts', merge: 'append', label: 'attendance alert' },
  // phase 7: aggregator channels (Swiggy / Zomato)
  { type: 'aggregator_channel', table: 'aggregator_channels', merge: 'edit', label: 'aggregator channel' },
  { type: 'aggregator_order', table: 'aggregator_orders', merge: 'append', label: 'aggregator order' },
  { type: 'integration_event', table: 'integration_events', merge: 'append', label: 'integration event' },
];

/** Rows that belong to another record and travel with it (the parent's id is the document's id). */
export const CORE_CHILDREN: Record<string, { table: string; parent: string }[]> = {
  refund: [{ table: 'refund_items', parent: 'refund_id' }],
  purchase: [{ table: 'purchase_items', parent: 'purchase_id' }],
  stock_count: [{ table: 'stock_count_items', parent: 'stock_count_id' }],
  recipe: [{ table: 'recipe_ingredients', parent: 'recipe_id' }],
};

export const coreEntity = (type: string): CoreEntity | undefined => CORE_ENTITIES.find((e) => e.type === type);
