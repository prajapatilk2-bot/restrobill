type Doc = Record<string, unknown>;

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function pickDiff(oldDoc: Doc, newDoc: Doc, fields: string[]): string | null {
  for (const f of fields) if (!same(oldDoc[f], newDoc[f])) return f;
  return null;
}

/**
 * Money records are final once the PC has issued them. The cloud keeps whatever it
 * already holds and refuses a later copy whose money fields differ. Returns the reason,
 * or null when the change is allowed.
 */
export function immutabilityViolation(type: string, oldDoc: Doc, newDoc: Doc): string | null {
  if (type === 'bill') {
    const f = pickDiff(oldDoc, newDoc, [
      'bill_number', 'order_id', 'table_id', 'subtotal', 'cgst_amount', 'sgst_amount',
      'service_charge_amount', 'discount_amount', 'discount_type', 'discount_value',
      'round_off', 'grand_total', 'created_by', 'created_at',
    ]);
    if (f) return `Finalized bill changed field '${f}'`;
    if (oldDoc.status === 'void' && newDoc.status !== 'void') return 'Voided bill cannot become active again';
    const slim = (d: Doc) =>
      ((d.items as Doc[] | undefined) ?? []).map((i) => [i.id, i.item_name, i.quantity, i.unit_price, i.cgst_amount, i.sgst_amount, i.line_total]);
    if (!same(slim(oldDoc), slim(newDoc))) return 'Finalized bill lines changed';
  }
  if (type === 'payment') {
    const f = pickDiff(oldDoc, newDoc, ['bill_id', 'method', 'amount', 'created_at']);
    if (f) return `Payment changed field '${f}'`;
    if (oldDoc.status === 'confirmed' && newDoc.status !== 'confirmed') return 'Confirmed payment cannot be undone';
  }
  if (type === 'order') {
    const f = pickDiff(oldDoc, newDoc, ['idempotency_key', 'created_at', 'order_type']);
    if (f) return `Order changed field '${f}'`;
    const oldItems = (oldDoc.items as Doc[] | undefined) ?? [];
    const newById = new Map(((newDoc.items as Doc[] | undefined) ?? []).map((i) => [i.id as string, i]));
    for (const it of oldItems) {
      const n = newById.get(it.id as string);
      if (!n) return 'An order line disappeared';
      const g = pickDiff(it, n, ['menu_item_price', 'variant_price_delta', 'quantity', 'cgst_rate', 'sgst_rate', 'menu_item_name']);
      if (g) return `Order line price snapshot changed ('${g}')`;
    }
  }
  return null;
}
