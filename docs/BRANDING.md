# The shop's look, the kitchen ticket and UPI (core phase 3)

Everything here is a setting in **Admin → Bill design** (`/admin/branding`). Nothing is fixed in the code.

## Business details
Name, Hindi name (optional), address, phone, email, GSTIN, FSSAI, a thank-you line, up to four extra header lines and a
**logo** (PNG or JPEG under about 300 KB). Leave a box empty and it is not printed. Each line on the bill also has its own
show/hide switch (see below). A GSTIN must be 15 letters and numbers.

The logo prints on a thermal printer **as a picture** (the same raster command that "text as picture" uses), so it works
on any printer that can print a ticket, and on A4 in the browser. A picture that cannot be read is left out and the rest of
the bill still prints.

## Bill design (with a live preview)
* Two copies: the **guest copy** and an optional **shop copy** printed with every bill.
* 24 show/hide switches per copy (logo, address, GSTIN, FSSAI, table, waiter, covers, CGST/SGST lines, offer line,
  "you saved", how it was paid, UPI QR, thank-you line, free/no-tax/split marks…).
* The guest copy can hide the waiter and table; the shop copy shows both.
* The words "TOTAL", the heading over the items and a title for each copy can be changed.
* The preview uses the same line builder as the printer (`packages/shared/src/ticket.ts`), on 58 mm, 80 mm and A4.

## Kitchen ticket (KOT)
Number (with the C / L series), date **and** time, kind of order, table **and** waiter code, number of people, items with
variants, add-ons and notes, the course (starters / main / sweet) and an urgent mark. Urgent items print first.

* A ticket that **adds** items to an order the kitchen already has says **UPDATE KOT** and *THESE ARE EXTRA*.
* A ticket that **takes items off** says **CANCEL KOT**, *DO NOT COOK THESE* and the reason.
* The three titles can be renamed. The kitchen screen shows the same words in colour, with the reason.

### Who may change an order the kitchen already has (the owner chooses)
| Setting | What happens |
|---|---|
| The waiter does it | the waiter's own permission is enough |
| **Somebody at the billing counter** (default) | the waiter *asks*; the counter takes the item off |
| A manager's PIN | even the cashier needs a manager's PIN, every time |

A reason is always required. The waiter sees their own running orders (`/waiter/orders`) and the answer to each request;
the counter sees the requests at **POS → Waiter requests**. Every request, answer and cancellation is in the audit log
with who, when and why.

## UPI
* **Two ids**: the first and a backup. The bill prints a QR for the exact amount still to pay, on the id in use.
* **Use backup UPI** and **Payment did not come** buttons on the POS payment screen. After *N* failed payments (the owner
  sets N; 0 = never) the backup takes over by itself. The owner can switch back at any time.
* **Honest limit:** without a payment gateway a QR is only a request for money. RestroBill cannot know whether the guest's
  UPI app worked, so the cashier looks at the bank app and presses "Payment received". The screen says so.
* **Gateway (optional): NOT BUILT.** Razorpay or Cashfree can be named and a key id saved, but RestroBill does not talk to
  them yet (no dynamic QR, no automatic confirmation), so every UPI payment still waits for the cashier. The screen says
  "not active yet". **The secret key is never typed into RestroBill and never stored in its settings.**

## Cloud, shop PC and emergency switch
All of the above are settings or records that follow `docs/CLOUD_PRIMARY.md` §18 (standby copy, hand-back, C and L series).
`kot_change_requests` is added once and answered once. Migration `010_branding_kot` only adds columns with safe defaults.
