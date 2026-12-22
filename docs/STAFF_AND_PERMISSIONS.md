# Staff, roles, permissions and approvals (core phase 1)

Everything here is set by the owner in **Admin**. Nothing needs a command.

## 1. Roles

A **role** is a template: a list of things a person may do. Five roles come ready:

| Role | Can do (default) |
|---|---|
| **Owner** | Everything. Can not be changed or removed. There is always at least one active owner. |
| **Manager** | Almost everything: billing, discounts with no limit, voids, menu, prices, tables, staff, approvals, reports. **Not**: roles and approval rules, salaries (seeing or approving), cloud and backup settings. |
| **Cashier** | POS, bills, discounts **up to 20 %** of the bill, voids, payments, reprints, menu names (not prices). |
| **Waiter** | Waiter app: take orders, add items. |
| **Kitchen** | Kitchen screen, print a kitchen ticket again. |

**Admin → Roles**: tick or untick each permission, set limits (for a discount: maximum % of the bill and/or maximum ₹),
or make a new role ("+ New role"). Permissions marked *coming later* belong to features of the next phases.

## 2. Staff

**Admin → Staff → + Add Staff**: name, phone, role, PIN, **Is a waiter**, salary.

- **PIN**: exactly **6 digits** for every new or changed PIN (the owner can change the length in Admin → Roles,
  "PIN length"). 000000 and 123456 are refused.
  People who still have a shorter PIN from the old version can still log in, but are asked to choose a 6-digit PIN at once.
- **Is a waiter**: ON = this person may use the waiter app and take orders, whatever their role. OFF = they can not.
- **Exceptions for this person**: give or take away a single permission for one person, with their own limit.
  Example: Meena is a Cashier (20 % discount), but for her alone the discount limit is 5 %.
- Nobody can give anybody more than they have themselves (a manager can not make an owner, nor raise their own limit),
  and a manager can not change the owner's PIN.
- **Deactivate** instead of delete: the person can not log in any more, their old bills keep their name.

## 3. Salary

- The salary (amount, monthly / daily / hourly) is typed when the person is added.
- After that it is **never changed directly**. "Salary" sends a **request** with a reason; somebody allowed to approve
  salaries (default: the owner) approves or rejects it on the Staff page. Both steps are in the audit log.
- People without **"See salaries"** never see any salary, not on screen and not from the server.

## 4. Approvals ("needs a manager")

**Admin → Roles → Approval rules**: for each action choose

- **Just do it** (default),
- **Needs a manager's PIN** – a window opens on the same screen; a manager picks their name and types their PIN, or
- **Needs approval from a manager** – the person writes a reason; the request appears in **Admin → Approvals** for the
  managers; once one of them approves, the action goes through by itself on the first person's screen.

You can also say *who* may approve each action (default: anybody with "Approve actions of other people").
Going **over a personal limit** (for example a discount above the cashier's 20 %) always asks for a manager's PIN.
An approval is for **that one action** (same bill, same amount), can be used **once**, and runs out after 30 minutes.
Five wrong manager PINs lock that manager for 5 minutes, like on the login screen.

## 5. Audit log

**Admin → Audit log**: who did what, when, the value before and after, the reason, and who approved it.
It covers discounts, voids and re-made bills, price and tax changes, staff, roles, approval rules, PIN changes,
salary requests and decisions. **Nobody can change or delete an audit line** – the database refuses it.

## 6. Cloud, shop PC and emergency switch

Roles, rules, salaries, salary requests, approvals and the audit log follow the same rules as everything else
(docs/CLOUD_PRIMARY.md):

- kept in PostgreSQL on the cloud; rebuilt from it when the cloud restarts;
- copied to the paired shop PC; during an emergency the PC uses its copy;
- handed back afterwards: **audit lines and approvals are only added, once**; a request decided on the PC keeps its
  decision; **a role, rule or salary changed on the PC goes to the Conflicts screen** – never merged silently;
- a PC linked to the older owner-report cloud does not send these records there (that cloud would refuse them).

## 7. What changed for an existing restaurant after the update

- admin → **Owner**, cashier → **Cashier**, waiter → **Waiter**. Everybody keeps "Is a waiter" ON, so nobody loses the
  waiter app.
- The old setting "cashier discount limit" became the Cashier role's limit.
- Old PINs keep working until the person logs in; then they must choose a 6-digit PIN.
