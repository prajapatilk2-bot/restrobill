> **Superseded.** The owner asked for the cloud to be the *primary* server and the billing PC the *emergency copy*.
> This document describes the earlier design (PC is the only writer). The new plan is in `docs/CLOUD_PRIMARY.md`.
> The parts that are reused (change capture, entity store, pairing, backup) are still described below.

# Cloud sync – how it works (developer notes)

Scope: Stage 1 (PC → cloud upload, owner page, encrypted backup) and Stage 2 (menu / basic settings
changed on the cloud reach the PC). Order taking, KOT and billing are **unchanged**: the billing PC is the only
writer of orders, KOT, bills and payments, saves locally first, and staff devices always use the local address.
V2 of the PRD (`docs/MASTER_PRD.md`) wins over V1; this work follows its Sections 2, 3 (3.11–3.14), 21, 23, 25.
Deploy steps for the owner: `docs/CLOUD_DEPLOY.md`.

```
 staff phones ──LAN──► billing PC (NestJS + SQLite)  ──HTTPS batches every ~10 min──►  cloud (NestJS on Render free)
                         │  sync_outbox (same txn)                                         │  PostgreSQL on Neon free
                         └─ daily encrypted export ◄───────────── GET /api/sync/export ◄───┘
                                                          owner phone ──HTTPS──► owner page
```

## 1. Capturing changes (the outbox audit)

The old `outbox` table + `EventsService.emit` is untouched (nothing reads it). It had gaps, so it was **not** reused:
tables create/update/delete, users, settings, menu categories/variants/add-ons, bill re-issue link updates and
`releaseTable` never emitted; `kot.created` was emitted *after* the KOT transaction committed; `EventsService`
swallows outbox insert errors.

Instead, migration `004_cloud_sync` adds **SQLite triggers** (35, `trg_sync_<table>_<op>`) on every business table.
A trigger writes a `sync_outbox` row *inside the same transaction as the change*, so a change and its sync record
commit or roll back together — no call site can forget. Triggers only fire once the PC is paired
(`sync_flags.paired=1`) and tag writes made while applying a cloud change (`origin=1`).

Tables **not** uploaded: `print_jobs`, `whatsapp_queue`, `pin_attempts`, `device_config`, WhatsApp auth files,
and `pin_hash` of users. Test `secrets never leave the PC` checks this on the cloud side.

## 2. Delivery

- Outbox row = "this entity changed". At send time the worker builds the **full document** of each changed entity
  (order + items + add-ons, bill + items + audit, payment + audit, KOT + items, menu item + variants + add-ons…)
  in one read transaction, coalescing several changes into one document. State-based sync makes retries and
  backfill trivial.
- Batches of ≤500 documents, strictly ordered by outbox `seq`. A row is marked `sent` **only after** the cloud
  acknowledges (`ackSeq >= batch max`), so a lost reply just means the same batch is sent again.
- Cloud ingest is **idempotent**: a document is applied only if its `seq` is higher than the stored one for the
  same device credential; otherwise it is counted as a duplicate and acknowledged. One transaction per batch.
- Failures: exponential back-off (30 s → 30 min), batch size halves, a record that fails 10 times or is
  permanently refused (HTTP 400/413/422 or immutability rule) is parked as `dead` (the *dead-letter list* on the
  Cloud Sync screen; retry button). A revoked PC (401/403) stops and shows "Link removed".
- State survives restarts: everything is in SQLite (`sync_outbox`, checkpoints in `device_config`).
- The sync worker never runs inside a billing request; a hanging cloud only holds one background `fetch`
  (100 s timeout, the free Render service needs up to ~1 min to wake).

## 3. Free-plan design (Render + Neon)

No disk writes on Render; `/healthz` does not touch the database (so health checks never wake Neon);
no polling from the owner page; PC cadence 10 min while data is pending, 30+ min check-ins when idle;
pull of Stage-2 changes piggybacks on the upload exchange; set-based upserts (3 queries per batch);
pool of 4 connections, 10 s idle timeout, one retry on dropped connections; migrations take a
`pg_advisory_xact_lock` (works through Neon's pooler); TLS verification on.

## 4. Tenant isolation

Every table carries `restaurant_id`; it is taken **only** from the authenticated owner session or device
credential, never from the request. Row-level security is deliberately *not* relied on (Neon's default role
bypasses it); isolation is enforced in every query and covered by tests, including identical entity ids in two
restaurants. Owner auth: scrypt, DB-backed lockout (5 wrong → 15 min), IP rate limits, `HttpOnly; SameSite=Strict;
Secure` cookie, JSON-only + Origin check on writes. Pairing codes: 10 chars, stored hashed, single use, 15 min.
Device credentials: stored as SHA-256 hash, revocable, one active per PC.

## 5. Money rules and conflicts (who wins)

| Data | Rule |
|---|---|
| Bills, bill lines, payments, order price snapshots | **Immutable on the cloud.** A copy whose money fields differ is refused, logged in `sync_conflicts` and dead-lettered on the PC. A void is accepted once; un-void and "confirmed → pending" are refused. No last-write-wins for money. |
| Orders / KOT / tables / users | PC is the only writer; cloud keeps the highest `seq` from the PC. Table deletes are the only deletes accepted. |
| Menu items / categories / basic settings (Stage 2) | May be changed from the cloud, **allowlisted fields only** (menu item: name, description, price, veg, available, archived, order; category: name, order, active; settings: restaurant name, address, phone). Tax rates, GSTIN, UPI, printer, users, bills: PC only. No create/delete from the cloud. |
| Same item changed on both sides | If the PC has a local change newer than the cloud change's base version, **the PC wins** and the cloud change is marked `rejected` (reason shown to the owner). Otherwise the cloud change is applied. Applied via the normal services, so existing menu rules (archive, no hard delete) still hold; past bills and order snapshots are never touched. |

## 6. Backup

Free plans are not a backup. Once a day (checked hourly) the PC pages through `GET /api/sync/export`, writes an NDJSON
dump with a SHA-256 manifest, gzips and encrypts it (`RBCB1`: scrypt N=2^15 → AES-256-GCM), writes `.tmp`, renames, **re-reads and
decrypts it to verify**, keeps the last 14 in `data/cloud-backups/`. The passphrase is stored only in the PC's
`device_config` and never returned by the API. The export excludes owner password hashes and device token hashes.
`apps/cloud/src/cli/restore.ts` loads a file into an **empty** database only; PCs must be linked again.

## 7. Not in this change / design note: second-PC takeover

Out of scope and **not implemented**: coordinator election, automatic failover, a second PC taking over ordering.
Sketch for later (V2 §3.11–3.14): the cloud already holds a full, ordered copy and per-device `last_ack_seq`; a
standby PC could (1) be paired as a second device, (2) pull the cloud snapshot instead of pushing, (3) only start
accepting orders after the owner presses "Take over" on the cloud page, which revokes/fences the old PC's
credential (so two PCs can never both write bill numbers), and (4) continue the bill-number sequence from the highest
number on the cloud. Needs: a per-restaurant `writer_epoch` carried on every exchange, a bill-number reservation
that does not depend on a single SQLite sequence, and a human decision for every takeover. Money rules above already
make a stale ex-primary unable to damage the cloud copy.

## 8. Known limits / facts found while auditing (not changed)

- `nextBillNumber` increments its sequence outside the bill-insert transaction, so numbers can have gaps. Pre-existing; the cloud tolerates gaps.
- `billing.service addPayment` and `payments.service` use different event payload keys (`payId` vs `paymentId`). Not used by sync (state-based).
- The WhatsApp provider logs a non-fatal `logger.child is not a function` warning on Linux start-up. Pre-existing.
- Tests use a real local PostgreSQL 16, not Neon: Neon-specific behaviour (pooler, cold start, TLS certificate chain) is covered by design, not by a test run.
