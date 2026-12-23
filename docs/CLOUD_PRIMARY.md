# Cloud is PRIMARY, the billing PC is the EMERGENCY copy – the plan

Status: **Stage A (plan).** Nothing in this document is built yet. It replaces the design in `docs/CLOUD_SYNC.md`
(PR #8), where the billing PC was the only place that wrote orders and the cloud was just a backup and an owner view.
The owner asked for the opposite, twice. This plan builds what the owner asked for, and says plainly what it costs and
where it can hurt.

Words used here: **cloud** = the server on the internet (Render + Neon). **PC** = the billing PC in the shop.
**Emergency mode** = staff screens talk to the PC because the cloud is not answering.

---

## 1. What changes, in one picture

| | Today (PR #8) | Wanted |
|---|---|---|
| Waiter phones, POS, admin open… | the PC's address (`http://192.168…`) | the **cloud** address (`https://….onrender.com`) |
| Orders, KOT, bills, payments are written to… | the PC | the **cloud database** |
| The PC is… | the boss | a **standby copy** that can take over |
| If the internet or the cloud is down… | nothing changes (PC is the boss) | screens **switch to the PC by themselves** |
| Printers | PC prints directly | the cloud cannot reach a shop printer, so a **print agent on the PC** collects the jobs and prints |

Honest consequence: **normal days now depend on the internet and on the cloud.** A free Render + Neon setup sleeps and
wakes slowly. The emergency copy exists exactly because of that. Section 9 says when to pay for a better plan.

---

## 2. The rules (the 10 things the owner asked for), in plain words, with how each is done

1. **Normal day.** Everyone opens the cloud address. Orders, KOT, bills, payments are saved in the cloud database
   before the screen says "done".
2. **The PC is a standby.** It runs the same app with its own database and keeps a current copy of the restaurant:
   menu, tables, staff (with PIN hashes), settings, open orders, open bills. Staff can log in on the PC with a PIN with no
   internet. The copy is pulled by the PC over an outgoing HTTPS connection (no router changes in the shop).
3. **Automatic emergency switch.** Every screen checks the cloud. If the cloud does not answer for N seconds
   (default **15**, a setting), the screen moves to the PC address by itself and shows an orange bar
   **"EMERGENCY MODE – local server"**. There is also a button **"Use local server now"**. If the cloud is only *waking up*
   (free Render needs up to about a minute), the screen shows **"Cloud is waking up…"** first and does **not** throw
   anything away.
4. **No order lost, none doubled.** Every order gets its identity number **once**, when the waiter presses the button
   on the phone, and keeps it through every retry (today's waiter app makes a new one with `Date.now()` on every
   try – that is a bug that would double orders). An unsent order waits inside the phone's browser (IndexedDB) and is retried.
   The server accepts the same order number only once.
5. **Automatic return.** When the cloud has been healthy for **60 seconds** *and* everything the PC wrote during the
   outage has been uploaded and confirmed by the cloud, screens go back to the cloud and show a green **"Back on cloud"**.
   Anything that clashes is **not** merged silently: the owner sees it on a screen.
6. **No clashes.** Two separate number series, append-only records, and one clear rule for tables (section 6).
7. **Printing.** A small **print agent** inside the PC app asks the cloud for waiting print jobs, prints them on the PC's
   printers (using the Printer Setup screen), and reports back. A job is printed **at most once**; if the PC cannot be
   sure, the job is shown in the Print Queue for a human (section 7). In emergency mode the PC prints directly.
8. **WhatsApp stays on the PC.** Cloud datacenter addresses get blocked by WhatsApp. The cloud puts messages in a
   queue; the PC agent sends them.
9. **Free-plan reality.** The PC pings the cloud during opening hours so it does not fall asleep. Every screen has a
   **cloud status light**. A simple page tells the owner when a cheap paid plan is worth it.
10. **Security.** HTTPS only, a real JWT secret, PIN lockout, separation between restaurants tested, no secrets in the
    repository. The owner types every password and key into Render/Neon/the PC; nobody pastes them into chat.

---

## 3. The biggest decision: how does the cloud hold the data? (needs your answer)

Today the app on the PC is written for **SQLite** (a file database, used in a simple one-step-at-a-time style in about
eight service files). The cloud must use **PostgreSQL on Neon**, because Render's free plan **forgets any file** when it
restarts or sleeps. There are three ways to bridge that:

| Option | What it means | Good | Bad |
|---|---|---|---|
| **1. Two copies of the business code** | Rewrite orders/KOT/bills/payments/menu/login for Postgres in `apps/cloud` and keep the PC version too | cloud code is "native" | **Two implementations of money rules that must always agree.** Every future fix is done twice. Highest long-term risk. |
| **2. Port the app to run on both SQLite and Postgres** | One app, but every query must work in both and become asynchronous | one code path per feature | Biggest rewrite; two SQL dialects to test forever; many rules (number series, locks) behave differently in Postgres |
| **3. Same app everywhere, Postgres is the safe store (recommended)** | The cloud runs the **same app** (same code, same SQLite engine, kept in memory). **Every committed change is first saved to Neon, then the screen is told "done".** When the cloud wakes up it rebuilds its working copy from Neon. | one set of business rules; the PC standby is the same app; reuses what PR #8 already built (change capture, entity store, pairing, backup) | needs a "rebuild from Neon" step and a rule "no answer until Neon has it"; only **one** cloud instance may run (fine for one restaurant on Render free/Starter) |

**Recommendation: Option 3.** In words: *the cloud keeps the restaurant in memory for speed, but Neon is the truth. If
the cloud restarts, nothing is lost, because a screen is only told "saved" after Neon has the change.* If Neon cannot be
reached, the cloud answers "not saved" (never "done"), and the screen retries or switches to emergency mode.

What PR #8 gives us for free: every change to orders/KOT/bills/payments/menu/tables/users/settings is already captured
by database triggers into an outbox; the entity store in Postgres; one-time pairing codes and revocable device
credentials; encrypted daily backup and restore; the browser test setup with a real PC and a real PostgreSQL.
What is new: **applying** stored changes back into the app's tables (needed both for the cloud rebuild and for the standby
PC), and the live write path "save to Neon first".

**Where one restaurant per cloud?** This plan assumes **one Render service + one Neon database per restaurant**, in the
owner's own accounts. Separation between restaurants is then by construction (different databases) and is also tested.
If you want **one cloud for many restaurants** (a business of your own), say so now – that is a different, bigger design.

---

## 4. How a screen switches to the PC (a browser rule that shapes the design)

A web page opened from **https** (the cloud) is **not allowed** to call an **http** address (the PC, `http://192.168…`).
Browsers block it ("mixed content"). So a screen cannot just "talk to the other server". Instead:

1. Every screen (waiter, POS, admin, kitchen) loads from the cloud and **installs itself as an offline-capable app**
   (a *service worker* keeps the screen files in the phone), so the screen still opens when the cloud is down.
2. It checks the cloud every few seconds (`/healthz`). Not answering for N seconds → it **navigates the whole page** to the
   PC address (a navigation to http is allowed). The PC address is stored in the phone after the first load (the owner
   sets it once in Admin).
3. **Unsent orders** live in the browser of the *cloud* address, which the PC page cannot read. So the PC page opens a hidden
   frame of the cloud screen (https inside http is allowed) and **receives the unsent orders from it**, then sends them to the
   PC. Every order keeps its original identity number, so nothing is doubled.
4. Staff are **already logged in** after the switch: the login token is signed with the same secret on cloud and PC.
   If that fails, they log in again with their PIN (works offline on the PC).
5. Going back is a normal navigation from the PC page to the cloud address.

Limits to say out loud: emergency mode only works for phones **on the shop's Wi-Fi** (not on mobile data); a **brand-new**
phone that never opened the cloud screen must use the PC address bookmark; if the PC is also off, there is no ordering.

---

## 5. Numbers (no clashes)

* **Bills:** the cloud uses `INV-C-2026-27-0001, 0002, …` and the PC (emergency) uses `INV-L-2026-27-0001, …`. Two series,
  each without gaps in itself. *Ask your accountant that two series are fine for your GST filing – this is normal, but it is
  a tax question, not a software one.*
* **KOT numbers:** running numbers per day as today, but with a letter: `C12` from the cloud, `L3` from the PC.
* **Everything else** (orders, order lines, KOTs, bills, payments) has a unique identity made on the device, so the same
  record can never be stored twice.

## 6. Who wins when both sides changed something

| Thing | Rule |
|---|---|
| Orders, order lines, KOTs, bills, payments | **Only ever added, never edited.** The cloud and the PC just add their records together. Same identity = same record = stored once. |
| "Completed", "voided", "payment confirmed", "item cancelled" | One-way switches. Once on, they stay on (a void on either side is a void). |
| A **table's** status/current order (edited on both sides) | **The side that holds the open bill wins.** The other change is not applied and is **shown to the owner** on the Conflicts screen. |
| Menu, prices, staff, settings changed on both sides | Changes during an outage are shown to the owner as conflicts; nothing is merged silently. |
| Past bills and price snapshots | Never changed by anyone (same as today). |

---

## 6a. Standby copy and staff PINs

The PC pulls from the cloud: menu, tables, staff, settings, open orders, open bills. Staff PINs are stored only as
**hashes** and travel only over HTTPS with the PC's own revocable credential. **Risk to know:** a 4-digit PIN has only
10,000 possibilities, so a leaked hash could be guessed. Recommended fix (in stage C): mix a **secret that only you know**
(typed once into Render and once into the PC) into every hash, so a stolen database alone is useless; and ask staff for
6-digit PINs. This changes how existing PINs are stored (they are re-hashed the next time each person logs in).

## 7. Printing from a cloud

The cloud cannot reach a printer in the shop. So the **PC print agent** makes an *outgoing* HTTPS call to the cloud
every second or two (long waiting), takes the next print job, prints it using the printer setup on the PC, and confirms.
"Exactly once" in plain words: the cloud gives a job to **one** agent only (a lease), the agent remembers it started the
job **before** it sends bytes, and confirms **after**. If the PC dies at the worst moment (bytes sent, no confirmation) the
ticket might or might not be on paper – the software cannot know – so it is **shown in the Print Queue as "check this one"**
and never silently printed twice or silently dropped. In emergency mode the PC prints by itself, as it does today. Browser
printing (A4/laser) works from the cloud screen directly.

## 8. WhatsApp
Stays on the PC (its session files never leave it). The cloud queues the message; the agent sends it and reports back.

---

## 9. Free plans: the honest version

* Render free **sleeps after about 15 minutes without visitors** and needs up to about a minute to wake. Neon free
  also sleeps and wakes in a second or two. The PC will ping the cloud during opening hours so it rarely sleeps, and every
  screen shows a status light (green / waking up / emergency).
* **Free plans are not good for a busy rush.** Slow wake-ups, limited power, no promises. Use them to try the system.
* The in-app page **"Free or paid?"** will say, in simple words: pay for the small Render plan that never sleeps when you
  (a) take orders every day, (b) have more than a few staff phones, (c) have ever seen "cloud is waking up" in service
  time, or (d) lose more than a few minutes to it. A Neon paid plan is worth it when the database keeps sleeping or hits
  the free storage/time limits. (Prices change – the page will link to the current price pages, not quote numbers.)

## 10. Security
HTTPS only (Render provides it; the app refuses plain http on the cloud). A real `JWT_SECRET` typed by the owner (the app
refuses to start on the cloud with the sample value). PIN lockout (already there; the lock now also works on the cloud).
Separation between restaurants is by separate databases and tested. No secrets in the repository; the PC and the cloud
read them from environment variables the owner types.

---

## 11. Stages (one draft PR each; none merged by me)

| Stage | What is built | Main proof |
|---|---|---|
| **A** | This plan | You read it and answer section 13 |
| **B** | Cloud serves **admin, POS and waiter** apps and takes **all writes**; staff login (PIN, lockout, JWT) on the cloud; "save to Neon before saying done"; rebuild-from-Neon on start; number series `C`; idempotency key made once per order | Three-part browser tests (cloud on PostgreSQL, PC on SQLite, fake printer) – normal day, restart of the cloud loses nothing, second restaurant cannot see the first |
| **C** | **PC standby copy**, staff PIN sync (with the secret mixed in), **print agent**, WhatsApp via the agent, series `L` | PIN login on the PC with no internet; a ticket printed once; menu changed on cloud appears on the PC |
| **D** | Automatic **switch**, **return**, browser **offline queue** (IndexedDB), conflict screen, keep-alive ping, status light, "Free or paid?" page | Kill the cloud in the middle of "Send Order"; order made on the PC; cloud back, data uploaded, no duplicates; numbering; cold-start delay |
| **E** | Deploy guide (Render + Neon, step by step in simple words, screenshots *described*) and the **real deployment done together with you** | Run on the real Render + Neon with you (I cannot do this alone: you must create the accounts and type the keys) |

### What the tests will be (all browser, empty data, screens only)
Three running parts: **cloud** (this app, PostgreSQL), **PC** (this app, SQLite), **fake printer** on port 9100. Cases:
normal day · cloud killed during an order · order made on the PC · cloud back and data uploaded with no duplicates ·
numbering · printed once · staff login on the PC with no internet · a slow cold start ("waking up", nothing lost).

**Honesty about test limits (will be repeated in every report):** the tests use a **local PostgreSQL**, not real Neon, and a
local copy of the cloud app, not real Render. They cannot prove how real Render/Neon behave (sleep/wake times, TLS,
limits, the pooler). That is checked only in stage E, together with you.

---

## 12. Risks, biggest first

1. **Option 3 is a large piece of work** and the most dangerous part is "never say done before Neon has it" plus the rebuild.
   Mitigation: build it first (stage B) and attack it with tests that kill the cloud at the worst moments.
2. **The internet becomes a daily dependency.** A weak shop internet line hurts every order, not just reports. If it is
   often down, emergency mode will be used often. (Consider a second internet line or a mobile hotspot for the PC.)
3. **Two sides, two number series, two tables rules** – clear in theory, but real shops produce odd cases. That is why the
   Conflicts screen exists and why nothing is merged silently.
4. **Browser limits** (section 4): mixed content, phones on mobile data, brand-new phones. These are rules of the web, not bugs.
5. **PIN hashes in the cloud** (section 6a).
6. **Free plan wake-ups in service time.** The honest answer is a paid plan (section 9).
7. **One cloud instance only.** Starting two copies of the cloud app would break the "memory + Neon" design. Render free/Starter run one.

## 13. Open questions (my recommended answer first)

1. **Data design:** OK to go with **Option 3** (same app, Neon is the safe store)? *Recommended: yes.*
2. **One cloud per restaurant** (your own Render + Neon), not one cloud for many restaurants? *Recommended: yes.*
3. **Two bill series** `INV-C-…` / `INV-L-…`: has your accountant agreed? (If not, an alternative is to give each side its own
   *block* of numbers, but that is harder to explain.) *Recommended: two series.*
4. **Emergency time:** 15 seconds default – and the 60 seconds "healthy" wait before going back – fine?
5. **PIN secret** (section 6a): OK to add a secret that you type once into Render and once into the PC, and to ask for
   6-digit PINs? *Recommended: yes.*
6. **Which paid plan to plan for?** If service time must be reliable from day one, should stage E assume the small paid
   Render plan instead of free?
7. **Printer setup:** the new Printer Setup (kitchen/bill printers, browser printing, kitchen screen) is in a separate PR that is
   not merged yet. The print agent will use it, so that PR should be merged before stage C.
8. **PR #8 pieces:** keep the owner page, entity store, pairing, backup/restore and tests (reused); retire the idea that the PC
   is the only writer. Anything you want kept exactly as it is?

## 14. What happens to the PR #8 work
Reused: change capture (triggers), the Postgres entity store, one-time pairing codes and revocable credentials, encrypted
backup + restore, the owner page, the three-part test harness.
Replaced: "the PC uploads, the cloud only stores" becomes "the cloud writes first, the PC copies". `docs/CLOUD_SYNC.md` gets a
note pointing here.

---

## 15. Stage B – what is built, how to run it, what is proven (and what is not)

**In one line:** the same RestroBill program can now run as **the cloud**. It serves the Admin, POS and Waiter screens, takes
every write, and **does not tell the screen "saved" until PostgreSQL (Neon) has the change**.

### 15.1 How it works (option 3, as agreed in section 3)

```
 screen ──► RestroBill (cloud) ──► working copy (fast, inside the container)
                                         │
                                         └──► PostgreSQL / Neon  ◄── the SAFE store
```

1. A screen sends a change (an order, a payment, a menu edit…).
2. The program applies it to its fast working copy, exactly as it always did.
3. **Before answering**, it writes that change to PostgreSQL in one transaction.
   - PostgreSQL has it → the screen gets "saved".
   - PostgreSQL does not → the screen gets **503 "NOT saved"** and says so in plain words. Sending the same order again
     cannot make a second one (every order carries an idempotency key).
4. When the container starts (a deploy, a crash, Render waking up), the working copy is **rebuilt from PostgreSQL before
   the first request is answered**. Anything PostgreSQL never confirmed is gone – which is exactly what the 503 already told you.

On the billing PC **nothing changes**: with no cloud settings, none of this code runs and no PostgreSQL connection is opened.

### 15.2 Settings (typed by the owner into the cloud host – never into chat, never into the repository)

| Setting | What it is |
|---|---|
| `RESTROBILL_ROLE=cloud` | Switches this program into cloud mode. Without it, it is the normal billing PC. |
| `DATABASE_URL` | The PostgreSQL / Neon address. **A secret.** |
| `RESTAURANT_ID` | A UUID. Every row is stamped with it; one restaurant can never read another's. |
| `PIN_PEPPER` | A secret (16+ characters). Staff PIN hashes are **encrypted with it** before they are stored, so a leaked database alone cannot be used to guess 4-digit PINs. Type it once here and once on the PC (stage C). **If it is lost, staff PINs cannot be read** and the owner must set new ones. |
| `JWT_SECRET` | As before (strong, random). |
| `BILL_SERIES` | Optional. Default `C` on the cloud, so bills read `INV-C-2026-27-0001` and can never collide with the PC's `L` series (stage C). |

The program **refuses to start** if `DATABASE_URL`, `RESTAURANT_ID` or `PIN_PEPPER` is missing, or if PostgreSQL cannot be
reached – a cloud that cannot keep orders must not accept them.

### 15.3 What is different on the cloud (on purpose)

- **WhatsApp is not started on the cloud.** It lives on the billing PC and its session files never leave it (section 8). Messages
  stay queued. (Stage C: the PC's agent sends them.)
- **File restore is refused** in Admin → System: the data lives in PostgreSQL, so a restored file would be silently undone at the
  next start. The refusal says why and that nothing was changed. Restore from Neon's own backups.
- Staff whose PIN is missing from the store keep their account but cannot log in until the owner sets a new PIN (a warning is logged).
- Only **one** cloud copy may run for a restaurant (the working copy is in memory). Render free/Starter run one.

### 15.4 What the tests proved (all on a **local** PostgreSQL 16, with the **real built server** as a child process)

`apps/server/test/cloud-stage-b.test.js` (7 tests) and the whole existing browser suite run again with the server as the cloud:

| Check | Result |
|---|---|
| A normal day: menu, table, order, bill are in PostgreSQL – not only in the container | PASSED |
| Container killed and replaced (empty working copy): bill `INV-C-…`, order and its items, table, menu all come back | PASSED |
| The staff PIN set before the restart still works; the admin is **not** reset to `0000` | PASSED |
| PINs are stored sealed (`v1.…`), never as a bcrypt hash in the clear | PASSED |
| PostgreSQL cut off **while running**: order answered **503 "NOT saved"**, never success | PASSED |
| …then the same order sent again → **exactly one** order in PostgreSQL | PASSED |
| PostgreSQL unreachable at start → the cloud refuses to start and says why | PASSED |
| A second restaurant on the same PostgreSQL sees none of the first one's data and cannot write into it | PASSED |
| Same order sent twice → one order | PASSED |
| File restore refused on the cloud, nothing changed | PASSED |
| **All 60 existing browser tests** (real Chromium, empty data, screens only) with the server as the cloud: 60 passed, 1 skipped (WhatsApp QR needs real WhatsApp) | PASSED |
| The same 60 on the billing PC (no cloud settings) still pass | PASSED |

### 15.5 What is NOT proven (said plainly)

- **Not tested against real Neon or real Render.** Local PostgreSQL and a local process cannot show Neon's wake-up delay, TLS, the
  pooler, connection limits, or Render sleeping. That is stage E, with you.
- **Speed is not measured.** Every change now waits for one PostgreSQL round trip. On a local database that is milliseconds; on
  Neon over the internet it will be longer. Nobody has timed a real rush hour.
- **Start-up time grows with history.** The rebuild reads every document. It was only run with test-sized data. Stage D should
  measure it with a year of bills before you rely on it.
- **Half-saved window:** a change that got a 503 may still sit in the container and be retried in the background (every 15 s). If the
  container is replaced before PostgreSQL ever takes it, it is gone. That is why the screen must (and does) say "NOT saved".
- **Browser tests are one process, not the three-part rig.** The PC (SQLite) and the fake printer parts of the three-part test belong to
  stage C and D; stage B proves the cloud half.
- **6-digit PINs are not enforced yet.** That changes how every shop logs in and needs your answer to question 5 in section 13.
- The older `apps/cloud` owner-report program is unchanged. Rows the cloud now writes share its `entities` table (marked `origin = 'cloud'`);
  how the owner page shows them is not checked in this stage.

### 15.6 Assumptions I made so stage B could start (change them and I will redo what depends on them)

Section 13 is still unanswered, so stage B follows my recommended answers: **option 3**, **one cloud per restaurant**, **two bill series
`C`/`L`** (your accountant has not been asked yet), and the **PIN secret**. Nothing here is hard to change *except* the bill series – if the
accountant refuses two series, tell me before any real bill is made on the cloud.

---

## 16. Stage C – the PC standby copy and the print agent (what is built, what is proven, what is not)

**In one line:** the shop PC keeps a current copy of the cloud's restaurant (so staff can log in on it with no internet), and an
**agent** on that PC prints the cloud's kitchen tickets on the shop's printers – each ticket **at most once**.

### 16.1 Pairing (owner, once)

1. **Cloud** (Admin, *Shop PC*): press **Make a pairing code**. It shows a code like `K7QM-4XPD` (works once, for 15 minutes).
2. **Shop PC** (Admin, *Shop PC*): type the cloud address, the code, and **the secret** (the same `PIN_PEPPER` you gave the cloud). Press **Pair this PC**.
3. If the PC already has its own menu, tables or bills it **asks first** (tick the box) and saves a **backup** before the cloud's copy replaces them.
4. The secret is checked **before anything is kept**: a wrong secret changes nothing.

The PC connects **outward** over https; nothing is set up on the shop router. The owner can **remove a PC** on the cloud and it stops working at once.

### 16.2 The copy

The PC asks the cloud every few seconds "what changed since number N?" and applies it: menu, tables, staff, settings, orders, bills, payments.
- **Staff PINs** arrive sealed with the secret and are opened on the PC, so **PIN login works on the PC with the cloud switched off**.
- The PC keeps **its own printer settings** (Printer Setup and the old printer fields) – the cloud's are never copied over them.
- **Bills made on a paired PC are numbered `INV-L-…`**, the cloud's are `INV-C-…`, so they can never clash. A PC that works alone keeps its old numbering.
- **Pause copying** (for using the PC on its own): the cloud then does not overwrite what is done on the PC. Stage D will switch and merge by itself.

### 16.3 The print agent: "at most once"

A ticket is in one hand at a time. The order of steps is the whole safety:

1. the agent asks for a ticket; the cloud **lends** it for 60 seconds (nothing sent yet)
2. the agent gets it ready (finds the printer in **this PC's** Printer Setup)
3. it writes **"started"** in its own ledger, then tells the cloud **"I am about to send"** and waits for the answer. The cloud answers only **after PostgreSQL has it**. No answer → **no sending**
4. it sends, writes "finished", and tells the cloud (kept and retried until the cloud has heard it, even after a restart)

| What goes wrong | What happens |
|---|---|
| Printer off / connection refused (**nothing was sent**) | goes back to the queue by itself after a short wait; prints once when the printer is back |
| Agent loses the ticket **before** "about to send" | the loan runs out; given to someone else (nothing was sent) |
| PC switched off **after** "about to send" | **"CHECK THIS ONE"**: a person looks at the printer and presses *Print again* only if it is missing. **Never printed a second time by itself** |
| Two agents ask at once | only one gets it; the other is refused if it tries to send |
| Cloud replaced while a ticket waits | the ticket was already in PostgreSQL; it prints after the cloud is back |

When it cannot be sure, it asks a person rather than printing twice (a wasted ticket is cheap; a double kitchen order is not). WhatsApp messages follow the same rules and are sent from the PC's own WhatsApp.

### 16.4 What the tests proved (real processes: cloud + PostgreSQL, PC + SQLite, fake network printer)

`apps/server/test/cloud-stage-c.test.js` – 11 tests:

| Check | Result |
|---|---|
| The PC copies the cloud's menu; a price change on the cloud reaches the PC by itself | PASSED |
| **PIN login on the PC with the cloud switched off** (right PIN in, wrong PIN and default `0000` out, no first-run wizard) | PASSED |
| A wrong secret is refused and **changes nothing**; a pairing code works only once | PASSED |
| A PC with its own menu is only replaced after confirmation, with a backup first | PASSED |
| **An order made on the cloud prints ONE ticket** on the shop printer through the agent (waited for a second copy: none) | PASSED |
| Two agents asking at the same moment: one gets the ticket, the other cannot send it | PASSED |
| An agent that goes quiet after "about to send": the ticket is **"check this one"**, not reprinted by itself; the red banner shows it; after a person presses *Print again* it prints **once** | PASSED |
| A PC switched off in the middle reports "check this one" when it comes back; nothing printed | PASSED |
| Printer switched off: retried by itself, ticket still comes out **exactly once** | PASSED |
| Cloud replaced while a ticket waits: the ticket survives and prints once | PASSED |
| WhatsApp message queued by the cloud is handed out once and recorded as sent | PASSED (the *protocol*; see below) |
| Only an admin can make a code; a removed PC is refused at once; the PC's own routes do not exist on the cloud | PASSED |

### 16.5 NOT tested / known limits (said plainly)

- **A real printer, the real Windows print spooler, Bluetooth/COM printers**: only a fake *network* printer was used. The "was anything sent?" rules for Windows and serial printers are written from the code, not tried on hardware.
- **Real WhatsApp**: no message was really sent. Only the cloud's queue and the hand-over rules were tested.
- **Real Neon and Render** (wake-up delays, TLS, limits) and **speed** with real internet delay: stage E, with the owner.
- **The agent keeps the database awake.** It asks the cloud every 2 seconds, so a free Neon database will not go to sleep while the shop PC is on. Neon's free plan has a monthly allowance of awake hours; whether it lasts a whole month must be checked in stage E, and the answer may be "use the paid plan" or "let the agent rest outside opening hours".
- **A lost "about to send" answer** (the cloud wrote it, the reply was lost on the way): the agent does not print, the ticket later shows "check this one" although nothing came out. Rare, and it errs on the safe side.
- **Emergency use is manual in this stage.** Screens do not switch to the PC by themselves, there is no offline order queue in the phone, and what is done on the PC during an outage is not uploaded back. That is stage D.
- The agent's order of steps was tested with a **fake printer that can only fail by being off**; a printer that fails halfway through a ticket was not simulated.

### 16.6 Also fixed in this stage (it belongs to stage B)

After a **cloud restart** the first-run wizard / "change your PIN" screen would have come back for an admin who had already changed the default PIN, because the "PIN already changed" marker was not kept. It travels with the sealed PIN now, and the stage B restart test checks for it. (I found it by reading the code while building the PC side, not from a failing test.)

---

## 17. Stage D – automatic switch to the shop PC, automatic return, nothing lost, nothing doubled

**In one line:** when the cloud stops answering, the shop's screens move to the shop PC by themselves; work goes on there; when the
cloud is back and has everything, the screens move back by themselves. Nothing is lost, nothing is stored twice, and nothing that
was changed on both sides is merged without the owner.

### 17.1 What the staff see

| Light / bar | Means |
|---|---|
| green **● Cloud** (corner) | normal |
| amber **"Cloud is waking up… nothing is lost"** | the cloud holds the request open (a sleeping free plan waking up). The screen waits; it does not move yet |
| amber **"The cloud is not answering"** + button **Use local server now** | no answer. After **15 seconds** (setting) waiter, POS and kitchen screens **move to the shop PC by themselves** |
| orange **EMERGENCY MODE – local server** | working on the shop PC. Staff log in again with their **PIN** (works with no internet) |
| orange "**Cloud is back. Handing over…**" then "**Going back in N s**" | the cloud answers again |
| green **Back on cloud** | returned. Everything done on the PC is on the cloud |

The screens go back only when **all three** are true: the cloud has answered for **60 seconds** (setting), the shop PC has handed over
**everything** it did, and **no order is still waiting on the phone**. Admin screens show the bar and buttons but do not move by
themselves (the owner may be setting up the PC).

### 17.2 No order lost, none doubled

- Every order gets its identity **once**, when the waiter starts it. (The waiter screen used to make a new one with the time on every
  press of *Send Order* – that could have put the same order in twice. Fixed.)
- *Send Order* saves the order **on the phone first** (IndexedDB), then sends it. No answer → **"Saved on this phone. It will be sent by
  itself – do NOT take this order again."** and a banner with the number waiting. It is retried by itself.
- When the screen moves to the shop PC, the waiting orders **travel with it** (in the address after `#`, which no server ever sees) and
  are sent to the PC with **their original identity**.
- The server stores one order per identity. The cloud also recognises the case "the cloud saved it, the answer was lost, the phone sent
  it to the PC": it keeps **one** and tells the owner (the kitchen may have had two tickets).

### 17.3 Numbers during an emergency

Bills on the PC are `INV-L-…`, KOTs are **`KOT #L1, L2…`** (the cloud's stay `KOT #1, 2…`). They count on their own, so they can
never clash.

### 17.4 Handing back (the rules of section 6, now in code)

| What the PC did | What the cloud does |
|---|---|
| new orders, KOTs, bills, payments | **added**. Same id = same record = stored once. Sending again changes nothing |
| completed, voided, item cancelled, payment confirmed, kitchen "ready" | **one-way**: switched on, never off |
| changed a finished bill's money | **refused** (bills are never changed; only a void passes) |
| freed a table that still has an open order on the cloud | the **cloud's** state is kept; shown on **Conflicts** |
| changed a price, the menu, staff or settings | **nothing changes on the cloud**. Shown on **Conflicts** with both versions: *Use the shop PC's version* / *Keep the cloud's version*. Meanwhile the PC goes back to the cloud's version |
| added a menu item | stays on the PC; shown on **Conflicts** to add or leave out (never deleted) |

The PC hands back **before** it copies anything from the cloud, so a change made on the PC is never overwritten before the cloud has
seen it.

### 17.5 New owner screens

- **Shop PC → Emergency address**: where screens go. The shop PC reports its own address; the owner can type another.
- **Conflicts**: both versions side by side, the differences highlighted, one button each.
- **Free or paid?**: how often and how long the shop PC could not reach the cloud (7 and 30 days), with plain advice and links to the
  current price pages (no prices quoted, they change).

### 17.6 What the tests proved

`apps/server/test/cloud-stage-d.test.js` (5, real processes: cloud + PostgreSQL, PC + SQLite, fake printer) and
`apps/e2e/failover/failover.spec.ts` (4, real Chromium, the same three parts):

| Check | Result |
|---|---|
| **The cloud is killed in the middle of "Send Order"**: the phone keeps the order, the screen moves to the shop PC **by itself**, the waiter logs in with the same PIN, the order is made there **once** with the phone's identity and printed as **KOT #L1** | PASSED |
| The cloud comes back: the screen shows "Cloud is back", **returns by itself**, "Back on cloud"; the cloud has the order **once**, no conflicts, the kitchen got **one** ticket | PASSED |
| A slow cold start (request held 9 s, longer than the 15 s rule's test value of 4 s): **"Cloud is waking up"**, the screen does **not** move, back to green | PASSED |
| **Use local server now** moves the screen at once | PASSED |
| Emergency on the PC with the cloud off: order, `KOT #L1`, `INV-L` bill and payment; when the cloud is back exactly **1 order, 1 KOT, 1 bill, 1 payment** in PostgreSQL; outage recorded | PASSED |
| Same order on both sides (answer lost): kept **once**, owner told, the PC drops its copy | PASSED |
| Price changed on the PC: cloud unchanged, conflict with both prices, PC back on the cloud's price; owner chooses the PC's price on the **Conflicts screen** → cloud and PC both follow | PASSED |
| Table freed on the PC while the cloud has an open order: cloud keeps it, conflict, PC follows the cloud | PASSED |
| A tampered copy of a finished bill does not change its money; a void passes; sending again changes nothing | PASSED |
| "Free or paid?" shows the outage | PASSED |
| Stages B (7) and C (11), unit tests (28), the whole browser suite on the PC (61 passed, 1 skipped) and as the cloud (40 passed, 22 skipped) | PASSED |

### 17.7 NOT tested / known limits (said plainly)

- **The real move from https (Render) to the shop PC's http address on a real phone and Wi-Fi.** The tests run on one machine over plain
  http. Browsers allow this move by the rules of the web, but it has not been tried on a real phone.
- **Opening a screen while the cloud is already down.** A small service worker keeps the screens in the phone after the first visit, so a
  screen should still open and then move. This only works over https (the real cloud) and is **not exercised by the tests**.
- **Phones on mobile data** cannot reach the shop PC. **A brand-new phone** that never opened the cloud screen must use the PC address. If the
  shop PC is off too, there is no ordering.
- **Staff log in again on the PC** (the cloud and the PC have different login secrets). The waiting orders are kept until they do.
- Only the **waiter's** orders are kept on the phone. A bill or payment pressed on the cloud while it dies gets the plain "NOT saved"
  message and must be done again on the PC.
- A **PIN changed on the PC** during an emergency is not carried to the cloud (it shows as a staff conflict without the PIN).
- **Real Render wake-up times**, real Neon, and how often the free plans really sleep: stage E.
- **Two shop PCs** paired with one cloud at the same time: not tested.

---

## 18. Stage E – putting it on Render + Neon (deploy guide and what had to change)

**The owner's guide:** `docs/DEPLOY_CLOUD.md` (very simple language, exact clicks for Neon and Render, the 4 secrets, how to back up the
PIN secret, linking the shop PC, the emergency address, and a live test list: a normal order, then switching the cloud off on purpose
and on again). `render.yaml` now deploys the **whole app** (`apps/server` + the screens) as the cloud. The old owner-view program
(`apps/cloud`) is no longer what Render runs; its guide is marked as replaced.

### 18.1 What the owner types (and what Render makes)

| Setting | Who | Notes |
|---|---|---|
| `DATABASE_URL` | owner pastes (from Neon) | secret. Use the **direct** address (Neon "Connection pooling" switched **off**) |
| `PIN_PEPPER` ("PIN secret") | owner makes and types | secret, 16+ characters. **Back it up** (guide step 1). Also typed once on the shop PC |
| `JWT_SECRET` ("login secret") | **Render makes** it | the cloud refuses to start with a weak or sample one |
| `SETUP_KEY` ("setup key") | **Render makes** it | read once for the first login, then deleted |
| `RESTAURANT_ID` | not needed | one cloud serves one restaurant; a fixed id is used when it is left out |

### 18.2 What changed in the program for a real deployment

- **The first login on the cloud needs the setup key.** A new cloud has an Admin with the default PIN `0000`, and the cloud is on the
  public internet: without this, anyone who found the address could take the restaurant. Only the **admin on the default PIN** is asked;
  staff the admin created log in normally; the shop PC is unchanged. If `SETUP_KEY` is not set at all, the cloud refuses the default PIN
  and says what to do.
- **A lost PIN secret is no longer a dead end.** Before, a wrong or lost `PIN_PEPPER` stopped the cloud for ever. Now the stop message says how
  to start the PINs again on purpose: a **new** `PIN_PEPPER` plus `RESET_STAFF_PINS=yes`. Every PIN is reset, the admin is back to `0000`
  **behind the setup key**, and **no restaurant data is touched**. If the secret is the right one, the flag is ignored, so leaving it on is
  harmless.
- The Neon address may contain `channel_binding=require`, which the database driver cannot do; it is removed (the connection stays
  encrypted). A start-up setting that some connection poolers refuse was replaced by a client-side timeout.
- Security headers and the proxy setting on the cloud; the upload limit raised for the shop PC's hand-back.
- A server **refuses** to run as the cloud with a weak login secret.

### 18.3 What the tests proved

`apps/server/test/cloud-stage-e.test.js` (12) + earlier suites, all green:

| Check | Result |
|---|---|
| `render.yaml` runs `apps/server` as the cloud, builds the screens, asks for `DATABASE_URL` and `PIN_PEPPER`, generates `JWT_SECRET` and `SETUP_KEY`, contains **no** secret value or database address, and has `autoDeploy: false` | PASSED |
| The guide names every setting `render.yaml` asks for | PASSED |
| First login: `0000` alone refused; wrong key refused; right key works; after the PIN is changed the key is never asked again; new staff log in without it | PASSED |
| A cloud started with no setup key refuses `0000` and names `SETUP_KEY` | PASSED |
| The shop PC is not affected (no key) | PASSED |
| A weak login secret is refused; `RESTAURANT_ID` can be left out | PASSED |
| Lost PIN secret: the cloud refuses to start and names the way out. With `RESET_STAFF_PINS=yes` + a new secret: **data kept**, old PINs dead, `0000` needs the setup key, new PINs set, **a later restart keeps them** (flag still on, nothing reset again) | PASSED |
| The Neon address with `channel_binding` is cleaned | PASSED |
| **Rehearsal of `render.yaml`:** the exact build command from a **clean copy** of the repository succeeds; the start command, with Render's variables and port 10000 and a Neon-style address, serves `/api/healthz`, `/admin` and the login with the setup key box | PASSED (on this computer) |
| Stages B (7), C (11), D (5), unit (34), failover browser (4), browser suite on the PC (61 passed, 1 skipped) and as the cloud (40 passed, 22 skipped, now entering the setup key) | PASSED |

### 18.4 NOT tested (said plainly)

- **Real Render and real Neon.** Nothing here touched them. The rehearsal proves the commands and the program, not the Render platform: its build
  time, its memory limit on the free plan (the app has not been measured against 512 MB), its wake-up time, and its health check.
- **The guide has not been followed by a person on the real Render and Neon pages.** The clicks are written from how those pages are known to look; **button names may differ**. The first real run is the real test of the guide.
- **Neon's connection pooler** (the guide says to use the direct address because the pooled one was not tried) and a real Neon wake-up delay.
- **The free plans' limits over a month** (Neon's awake hours with the shop PC polling).
- **A real phone, real Wi-Fi and the https-to-http jump**, as in stage D.
- Existing restaurants: **old bills on the shop PC are not carried to the cloud** (they stay in the PC's backup). The guide says so.

## 18. Records added by the core features (phase 1 and later)

Every new table joins the rules above through one list, `apps/server/src/modules/sync/core-entities.ts`:

| Record | Kept on the cloud, copied to the PC | When the PC hands it back |
|---|---|---|
| role, rule/setting (`app_config`), salary | yes | different on both sides → **Conflicts screen** |
| salary request, approval | yes | added once; a decision (pending → approved/rejected) is filled in once, never undone |
| audit line | yes | added once; can never be changed (the database refuses edits) |
| credit note (`refunds`, `refund_items`) | yes | added once; never edited anywhere (like bills and payments) |
| offer | yes | different on both sides → **Conflicts screen** |
| offer used (`offer_usages`) | yes | added once (that is how a usage limit survives an outage) |
| the day's cash (`cash_days`) | yes | different on both sides → **Conflicts screen** |
| waiter's request to change an order (`kot_change_requests`) | yes | added once; the answer (pending → done/refused) is filled in once |
| the shop's look and UPI ids (`branding.*` in `app_config`) | yes | different on both sides → **Conflicts screen** |
| hold on a table or service (`holds`) | yes | added once; being lifted is filled in once. A hold that runs out is worked out from the clock, never written |
| expense (`expenses`) | yes | added once; approval (pending → approved/refused) filled in once; never edited |
| cancelled expense (`expense_voids`) | yes | added once (it is a separate record, so the expense itself is never edited) |
| repeating expense (`expense_recurring`) | yes | added once; stopping it is filled in once |

These records are captured only on the cloud and on a PC paired with it (`sync_flags.core_capture`), never sent to
the older owner-report cloud. Bill, KOT and refund numbers keep the C (cloud) and L (shop PC) series.

**Why a bill never carries the amount given back.** A finalized bill is append-only: the cloud refuses an edit to it
from the shop PC. So the money given back is *counted from the credit notes* each time a bill is read, instead of
being stored on the bill. A refund made during an outage therefore shows up correctly on the cloud as soon as the
credit note is handed back — nothing has to be edited.

Checked by `apps/server/test/core-phase-2.test.js` (cloud + PC): the offer reaches the PC, the PC gives money back
during an outage with the `L-CN-…` number, the credit note arrives on the cloud exactly once, the cloud bill is
unchanged, and everything survives a cloud restart (the working copy is rebuilt from PostgreSQL).

**Phase 3 (the shop's look, the kitchen ticket, UPI).** The business details, the bill design, the kitchen-ticket design,
the rule for changing an order and the two UPI ids are ordinary settings, so they follow the settings rule above. The
logo is stored inside the setting as a small picture (under about 300 KB), so it travels to the shop PC and back with
nothing else to copy. A staff member's short code (`users.staff_code`) travels with the staff record. The count of UPI
payments that did not come (`upi.failures`) is kept the same way. No gateway secret is ever stored: only the key id.

Checked by `apps/server/test/core-phase-3.test.js` (cloud + PC): the look and the UPI ids reach the PC, a waiter's request
made on the PC during an outage is handed back exactly once, can be answered on the cloud, and survives a cloud restart.

**Phase 4 (tables, holds, expenses, reports).** Tables get a `section` and an `is_active` flag (a removed table is hidden, never
deleted, so the bills made on it keep its name; the older "the side that holds an open order wins" rule for tables still
applies). Holds and expenses follow the table above.

*A repeating expense is made on whichever machine looks first, with a fixed id worked out from the repeating expense and the
day* (`occurrenceId`). The cloud and the shop PC therefore make the same row and the hand-back sees "already there": it can
never be doubled, and nothing has to run in the background. If the day it belongs to is already closed it is put on today
instead, so a closed day never changes.

*Reports are never stored.* They are worked out from bills, payments, credit notes and expenses every time, in the shop's own
timezone (`util/shop-time.ts`), so there is nothing to copy between the cloud and the PC and nothing that can disagree.

Checked by `apps/server/test/core-phase-4.test.js` (cloud + PC): the table, its section and its hold reach the PC; a hold lifted
and an expense made on the PC during an outage arrive on the cloud exactly once; the repeating rent is there once on both
sides; and it all survives a cloud restart.
