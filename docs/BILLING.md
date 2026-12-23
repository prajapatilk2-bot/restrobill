# Billing and orders (core phase 2)

Everything here is a **setting**. Nothing about money is fixed in the code: the names, the charges, the tax, the
payment modes and the offers are all yours to change in **Admin → Billing rules** and **Admin → Offers**.

Money is always kept in **paise** (whole numbers). ₹1 = 100 paise, so nothing is ever lost to rounding.

---

## 1. Kinds of order

Admin → Billing rules → *Kinds of order*.

| Setting | What it does |
|---|---|
| Name / Hindi name | What the POS shows (for example "Dine-in / डाइन-इन") |
| Bill letters | Put in the bill number, so each kind counts on its own (for example `INV-T-2026-27-0001`) |
| On | A kind that is off takes no new orders |
| Service charge % | Added to this kind only |
| Packing ₹ per bill / per item | Takeaway and delivery charges |
| Delivery ₹ | Flat delivery charge |
| Uses a table | Dine-in uses a table; takeaway and delivery do not |
| No tax on this kind | Bills of this kind carry no tax at all |

Dine-in and Takeaway are always there (they can be renamed, not removed). Delivery is ready to switch on, and you can
add your own kinds (an aggregator, a party counter, anything).

## 2. Tax

Admin → Billing rules → *Tax slabs* and *How tax is worked out*.

- Tax slabs are a list you edit (GST 5%, 12%, 18%, none…). Each dish picks one; one slab is the normal one.
- **Menu prices already include tax**: on, the tax is taken out of the price; off, it is added on top.
- **IGST**: switch it on if you bill guests from other states. The POS then has a tick "Guest is from another state",
  and that bill carries one IGST line instead of CGST + SGST.
- **Round the total**: do not round, to the nearest rupee, up, or down.
- Service charge, packing and delivery can each be taxed or not.

The order of the sums, in both the POS preview and the bill: items → discount and offers (spread over the lines in
proportion) → packing, delivery, service charge → tax → round off.

## 3. Payment modes

Cash and UPI are always there; Card, Wallet and Other are ready to switch on, and you can add your own.
For each mode: *counts as cash in the drawer*, *cashier confirms the money*, *needs a reference number*.

**A bill can only be closed by choosing a mode.** No bill is ever "paid" without one, and no bill can be overpaid.

## 4. Splitting a bill

Two different things, both under one permission (`bill.split`):

- **Split by item** — each guest gets their **own bill with its own number**. Every portion of every item must be in
  exactly one part, so nothing is billed twice and nothing is forgotten.
- **Share one bill** (equal parts, percents or fixed amounts) — **one** bill, paid in parts, each part with its own
  payment mode. The bill, its number and its tax do not change. This is the right way to share a table's bill: making
  separate bills out of a money split would change the tax.

## 5. Free (complimentary) bills and items

Needs `bill.complimentary` and a reason. The whole bill or single items can be free. What the food would have cost is
kept on the bill (`complimentaryAmount`) and reported on its own, so free food is never mixed with sales.

## 6. Bills with no tax

Off until you switch it on. Needs `bill.nonTax`. These bills have **their own number letters** (`NT` by default) and
are shown separately in the day's money and in every report.

## 7. Money given back (refunds / credit notes)

- A finalized bill is **never edited**. Money going back makes a **credit note** with its own number (`CN` by default,
  counting on its own, with the same C / L letters as bills so the cloud and the shop PC can never clash).
- Whole bill or single items, with the reason kept.
- Never more than was actually paid, and never more than what is left after earlier credit notes.
- The amount given back is **counted from the credit notes**, not stored on the bill — that is what keeps the bill
  itself untouched, on the cloud and on the shop PC alike.
- Needs `bill.refund`; the role's limit (for example ₹5000 for a manager) is checked against the real amount, and a
  bigger refund asks for a manager's PIN on the same screen.

## 8. Offers

Admin → Offers. Each offer can be: percent off, flat ₹ off, buy X get Y, or a combo price. Conditions:

smallest bill · days of the week · time of day (happy hour) · start and end date · kinds of order · dishes or
categories · coupon code · one mobile number · uses in all · uses per guest · can be used with other offers ·
a manager must approve it (`offers.approve`).

An offer is the **owner's own rule**, so it does not eat into anybody's personal discount limit. A discount the cashier
types does.

## 9. The day's money

Admin → Day's money. For the day you choose: cash at the start, what came in and went back **by mode**, what should be
in the drawer, what was counted, and the difference. Bills of the day are summed too: sales, tax, discounts, offers,
free food, non-tax bills, cancelled bills and credit notes. Closing the day writes the difference to the audit log.

## 10. What is written in the audit log

Every money change: the discount, a free bill or item, a non-tax bill, a split, money given back, a change to the
billing rules, an offer made or changed, the cash counted at the end of the day. Each line has who, when, what it was
before, what it is now, and the reason. The audit log can not be edited or deleted — the database itself refuses.

## 11. Cloud, shop PC and the emergency switch

The new tables (`refunds`, `refund_items`, `offers`, `offer_usages`, `cash_days`) follow the rules in
[CLOUD_PRIMARY.md](CLOUD_PRIMARY.md):

- the shop PC keeps a standby copy of them all;
- during an outage the PC can bill, take payment and give money back, with the **L** letters, so numbers never clash;
- when the cloud is back, refunds, offers used and the day's cash are handed back **exactly once**;
- bills, payments and credit notes are append-only (they are never edited anywhere), and anything else changed on both
  sides at once waits on the **Conflicts** screen instead of being merged silently.

## 12. Permissions used by this phase

`bill.create` · `bill.discount` (with a % and ₹ limit) · `bill.split` · `bill.complimentary` (₹ limit) ·
`bill.refund` (₹ limit) · `bill.nonTax` · `payment.record` · `offers.manage` · `offers.approve` ·
`reports.cashflow` · `cash.manage` · `settings.general` (the billing rules).
