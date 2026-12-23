# Tables, holds, expenses and reports (core phase 4)

Everything below is a setting in Admin with an on/off switch. Each action checks its own permission and is written in the
audit log (who, when, before, after, why).

## Tables and sections (POS and Admin)
* **POS → Tables → + Add table**: name, how many people, and a **section** ("Garden", "AC hall", "Roof"). Tables are shown
  grouped by section. **Edit** renames or moves a table; **Remove this table** takes it off the screens.
* Needs the permission *Add, rename and remove tables*. A table with a guest cannot be removed. A removed table is kept in
  the database so the bills made on it still show its name; adding the same name again brings it back.

## Holds
* **Hold a table** (free tables only): a reason (quick picks or your own), and optionally a number of minutes after which it
  lifts itself. Held tables show "On hold" with the reason on the POS and the waiter app, and take no orders.
* **Hold a service** (takeaway, delivery, Swiggy, Zomato… any kind of order without a table): the server refuses its orders
  with the reason until the hold is lifted.
* Permissions: *Hold a table* and *Put a service on hold*. Rules (on/off, quick reasons, default minutes, reason required)
  are in **Admin → Tables**.
* A hold that runs out is worked out from the clock each time somebody asks, so a missed timer cannot strand a table.

## Expenses (POS and Admin → Expenses)
* Category (your own list, with an optional Hindi name), vendor (your own list), amount, **payment mode** (cash comes out of
  the day's cash drawer), a note, and a **photo of the bill** (opens the camera on a phone; shrunk before it is sent).
* Rules you set: above ₹*X* an expense **waits for approval** (default ₹5,000) and does not count until somebody with *Approve
  expenses* says yes; above ₹*Y* a **photo is required**; a note may be required; each person's own spending limit is the
  limit on their *Add an expense* permission (above it a manager's PIN is asked).
* Nobody approves their own expense (except the owner). A person who may approve is not stopped by the approval rule.
* An expense is **never edited or deleted**. A mistake is **cancelled with a reason** that is kept; a closed day cannot change.
* **Repeating expenses** (rent, salary, gas): daily, weekly or monthly. Made by themselves with a fixed id, so never twice.
* **Day-end**: Admin → The day's money shows what was *spent* in each mode, lowers the cash that should be in the drawer, and
  says how many expenses are still waiting. (This also fixes the day boundaries: a day is midnight to midnight in the
  **shop's** timezone, not the timezone of the computer the server runs on.)

## Reports (Admin → Reports)
Each report has its own permission, a date range and a "where made" filter (everywhere / the main server / the shop PC in an
emergency). What a report counts is written under it. Cancelled (void) bills are never counted as sales; money given back is
a credit note on the day it was given.

| Report | Permission |
|---|---|
| Sales by day · item · category · kind of order · payment mode | *See sales reports* |
| Sales by staff · Discounts, voids and refunds by staff | *See sales by staff…* |
| Sales by tax rate · GST summary (credit notes taken off) | *See the tax and GST reports* |
| Menu performance (best, slow, did not sell) | *See how each dish is selling* |
| Money by payment mode (taken, given back, spent) | *See the day's money* |
| Expenses (by category, vendor or day) | *See the expense report* |
| Bills with no tax | *See the bills made with no tax* |
| Download CSV / Excel / PDF | *Download a report* (plus the report's own permission) |

Downloads are written by hand (no extra libraries): CSV (with a byte-order mark for Hindi, and a quote in front of anything that
looks like a spreadsheet formula), a real `.xlsx` with numbers (not text), and a PDF in a standard font (the rupee sign is
written "Rs."). Every download is in the audit log.

**Tax maths.** A bill's discount is shared between its items by price (to the paise, the parts add up exactly), so "taxable"
is what the guest was taxed on. The tax amounts are the ones on the bills; if the lines and the bills differ by rounding it
is shown as a row, never hidden. Bills with no tax are not in the GST report.

## Updating an older shop
Migration `011_tables_expenses` only adds columns and tables with safe defaults. New permissions are added to the stored roles
**once** (`LATER_ROLE_KEYS`): Manager and Cashier get the new table/report permissions, Waiter gets *take an item off an
order*. A permission the owner switched off later is never switched back on.

## NOT BUILT
* **Several outlets.** The data has no outlet field, so there is one outlet per install. The "where made" filter separates the
  main server from the shop PC in an emergency. A real multi-outlet filter is not built.
