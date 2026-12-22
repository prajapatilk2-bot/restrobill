/**
 * Offers. The owner writes them in Admin; this file works out what they take off a bill. The POS shows the same thing
 * before the bill is made, because both sides call `applyOffers`.
 *
 * Kinds: percent off, flat money off, buy X get Y, and a combo price for a set of dishes.
 * Each offer can be limited by day and time (happy hour), dates, order type, dishes or categories, a smallest bill,
 * a coupon code, one customer, and how many times it may be used.
 */

export type OfferKind = 'percent' | 'flat' | 'bogo' | 'combo';

export interface Offer {
  id: string;
  name: string;
  hindiName: string;
  enabled: boolean;
  kind: OfferKind;
  /** percent: basis points. flat: paise. combo: the price of the whole set, in paise. bogo: not used. */
  value: number;
  /** never take off more than this, in paise (0 = no limit) */
  maxDiscount: number;
  /** buy X get Y: buy this dish … */
  buyItemId: string;
  buyQty: number;
  /** … and get this one (empty = the same dish) */
  getItemId: string;
  getQty: number;
  /** how much off the free ones: 10000 = free, 5000 = half price */
  getDiscountBps: number;
  /** combo: every one of these dishes must be on the bill */
  comboItemIds: string[];
  /** only these dishes / categories count for the discount (empty = the whole bill) */
  itemIds: string[];
  categoryIds: string[];
  /** only for these order types (empty = all) */
  orderTypeIds: string[];
  /** smallest bill before the offer works, in paise */
  minBill: number;
  /** days of the week, 0 = Sunday (empty = every day) */
  days: number[];
  /** "HH:MM", both empty = all day. An end before the start means it runs past midnight. */
  startTime: string;
  endTime: string;
  /** "YYYY-MM-DD", empty = no limit */
  startDate: string;
  endDate: string;
  /** the guest must say this code (empty = the offer is offered by itself) */
  couponCode: string;
  /** only for this customer's phone number (empty = anybody) */
  customerMobile: string;
  /** how many times in all (0 = no limit) and per customer (0 = no limit) */
  usageLimit: number;
  perCustomerLimit: number;
  /** may be used together with other offers */
  stackable: boolean;
  /** a manager must approve each use */
  needsApproval: boolean;
  /** put on the bill by itself when it fits (otherwise the cashier picks it) */
  autoApply: boolean;
  createdAt?: string;
}

export const emptyOffer = (): Omit<Offer, 'id'> => ({
  name: '', hindiName: '', enabled: true, kind: 'percent', value: 1000, maxDiscount: 0,
  buyItemId: '', buyQty: 1, getItemId: '', getQty: 1, getDiscountBps: 10000, comboItemIds: [],
  itemIds: [], categoryIds: [], orderTypeIds: [], minBill: 0, days: [], startTime: '', endTime: '',
  startDate: '', endDate: '', couponCode: '', customerMobile: '', usageLimit: 0, perCustomerLimit: 0,
  stackable: false, needsApproval: false, autoApply: true,
});

export interface OfferLine { menuItemId: string; categoryId: string; unitPrice: number; quantity: number; complimentary?: boolean }

export interface OfferContext {
  lines: OfferLine[];
  orderTypeId: string;
  /** local time of the restaurant */
  now: Date;
  customerMobile?: string;
  /** codes the cashier typed */
  couponCodes?: string[];
  /** how often each offer has been used in all, and by this customer */
  usedTotal?: Record<string, number>;
  usedByCustomer?: Record<string, number>;
}

export interface OfferResult { offer: Offer; discount: number; why: string }

const hhmm = (d: Date): string => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const ymd = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Is this offer allowed right now, for this bill? Returns the plain reason when it is not. */
export function offerBlockedReason(o: Offer, ctx: OfferContext): string | null {
  if (!o.enabled) return 'This offer is switched off.';
  const today = ymd(ctx.now);
  if (o.startDate && today < o.startDate) return `This offer starts on ${o.startDate}.`;
  if (o.endDate && today > o.endDate) return `This offer ended on ${o.endDate}.`;
  if (o.days.length && !o.days.includes(ctx.now.getDay())) return 'This offer is not for today.';
  if (o.startTime && o.endTime) {
    const t = hhmm(ctx.now);
    const inside = o.startTime <= o.endTime ? t >= o.startTime && t <= o.endTime : t >= o.startTime || t <= o.endTime;
    if (!inside) return `This offer is only from ${o.startTime} to ${o.endTime}.`;
  }
  if (o.orderTypeIds.length && !o.orderTypeIds.includes(ctx.orderTypeId)) return 'This offer is not for this kind of order.';
  if (o.couponCode && !(ctx.couponCodes ?? []).some((c) => c.trim().toUpperCase() === o.couponCode.trim().toUpperCase())) return 'This offer needs its coupon code.';
  if (o.customerMobile && (ctx.customerMobile ?? '').replace(/\s/g, '') !== o.customerMobile.replace(/\s/g, '')) return 'This offer is for one customer only.';
  if (o.usageLimit > 0 && (ctx.usedTotal?.[o.id] ?? 0) >= o.usageLimit) return 'This offer has been used up.';
  if (o.perCustomerLimit > 0 && (ctx.usedByCustomer?.[o.id] ?? 0) >= o.perCustomerLimit) return 'This customer has already used this offer.';
  const billed = ctx.lines.filter((l) => !l.complimentary);
  const subtotal = billed.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
  if (o.minBill > 0 && subtotal < o.minBill) return `This offer needs a bill of at least ₹${(o.minBill / 100).toFixed(2)}.`;
  if (o.kind === 'combo' && !o.comboItemIds.every((id) => billed.some((l) => l.menuItemId === id))) return 'The combo needs all its dishes on the bill.';
  if (o.kind === 'bogo') {
    const have = billed.filter((l) => l.menuItemId === o.buyItemId).reduce((s, l) => s + l.quantity, 0);
    if (!o.buyItemId || have < o.buyQty) return 'The dish for this offer is not on the bill enough times.';
    const getId = o.getItemId || o.buyItemId;
    const freeAvailable = billed.filter((l) => l.menuItemId === getId).reduce((s, l) => s + l.quantity, 0);
    if (freeAvailable < (o.getItemId ? o.getQty : o.buyQty + o.getQty)) return 'The free dish of this offer is not on the bill.';
  }
  if (discountOf(o, ctx) <= 0) return 'This offer takes nothing off this bill.';
  return null;
}

/** What this offer takes off, in paise. */
export function discountOf(o: Offer, ctx: OfferContext): number {
  const billed = ctx.lines.filter((l) => !l.complimentary);
  const counts = (l: OfferLine): boolean =>
    (!o.itemIds.length && !o.categoryIds.length) || o.itemIds.includes(l.menuItemId) || o.categoryIds.includes(l.categoryId);
  const pool = billed.filter(counts).reduce((s, l) => s + l.unitPrice * l.quantity, 0);
  let d = 0;
  if (o.kind === 'percent') d = Math.round((pool * o.value) / 10000);
  else if (o.kind === 'flat') d = Math.min(o.value, pool);
  else if (o.kind === 'combo') {
    const comboPrice = o.comboItemIds.reduce((s, id) => {
      const line = billed.find((l) => l.menuItemId === id);
      return s + (line ? line.unitPrice : 0);
    }, 0);
    d = Math.max(comboPrice - o.value, 0);
  } else if (o.kind === 'bogo') {
    const getId = o.getItemId || o.buyItemId;
    const price = billed.find((l) => l.menuItemId === getId)?.unitPrice ?? 0;
    const bought = billed.filter((l) => l.menuItemId === o.buyItemId).reduce((s, l) => s + l.quantity, 0);
    const sets = Math.floor(bought / (o.getItemId ? o.buyQty : o.buyQty + o.getQty));
    const haveFree = billed.filter((l) => l.menuItemId === getId).reduce((s, l) => s + l.quantity, 0);
    const freeCount = Math.min(sets * o.getQty, o.getItemId ? haveFree : Math.max(haveFree - sets * o.buyQty, 0));
    d = Math.round((price * freeCount * o.getDiscountBps) / 10000);
  }
  if (o.maxDiscount > 0) d = Math.min(d, o.maxDiscount);
  return Math.max(Math.min(d, pool), 0);
}

/**
 * Picks the offers for this bill: the ones the cashier chose, then the automatic ones that fit.
 * An offer that may not be used together with others is used alone, whichever gives the guest the most.
 */
export function applyOffers(offers: Offer[], ctx: OfferContext, chosenIds: string[] = []): { applied: OfferResult[]; total: number } {
  const usable = offers
    .filter((o) => offerBlockedReason(o, ctx) === null)
    .filter((o) => o.autoApply || chosenIds.includes(o.id) || (o.couponCode && (ctx.couponCodes ?? []).length > 0))
    .map((o) => ({ offer: o, discount: discountOf(o, ctx), why: o.name }))
    .sort((a, b) => b.discount - a.discount);
  if (usable.length === 0) return { applied: [], total: 0 };

  const stackable = usable.filter((r) => r.offer.stackable);
  const stackTotal = stackable.reduce((s, r) => s + r.discount, 0);
  const best = usable[0];
  // an offer that can not be stacked is only worth it if it beats everything that can be stacked together
  if (!best.offer.stackable && best.discount >= stackTotal) return { applied: [best], total: best.discount };
  const chosen = stackable.length ? stackable : [best];
  return { applied: chosen, total: chosen.reduce((s, r) => s + r.discount, 0) };
}
