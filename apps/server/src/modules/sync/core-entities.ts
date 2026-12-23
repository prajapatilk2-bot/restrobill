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
];

/** Rows that belong to another record and travel with it (the parent's id is the document's id). */
export const CORE_CHILDREN: Record<string, { table: string; parent: string }[]> = {
  refund: [{ table: 'refund_items', parent: 'refund_id' }],
};

export const coreEntity = (type: string): CoreEntity | undefined => CORE_ENTITIES.find((e) => e.type === type);
