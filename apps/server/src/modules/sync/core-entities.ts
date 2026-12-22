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
];

export const coreEntity = (type: string): CoreEntity | undefined => CORE_ENTITIES.find((e) => e.type === type);
