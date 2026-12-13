# RestroBill – Module Wiring

## Module Dependency Graph

```
         ┌──────────────┐
         │  DatabaseService  │  (Global, constructor-init, WAL mode)
         └──────┬───────┘
                │ injected into all modules
                ▼
 ┌──────────────────────────────────────────┐
 │  EventsService  (outbox + EventEmitter2) │
 └──────┬───────────────────────────────────┘
        │ emits domain events consumed by:
        │  → RealtimeGateway (broadcasts WS)
        │  → KotService      (auto-print on order.placed)
        │  → WhatsappService (send bill on payment.confirmed)
        ▼
 ┌────────────┐  ┌────────────┐  ┌────────────┐  ┌──────────────┐
 │ AuthModule │  │TablesModule│  │  MenuModule│  │SettingsModule│
 └────────────┘  └────────────┘  └────────────┘  └──────────────┘
        │               │               │
        └───────────────┴───────────────┘
                        │ used by
                        ▼
                 ┌─────────────┐
                 │ OrdersModule│  placeOrder → KotModule (print KOT)
                 └──────┬──────┘
                        │ orderId used by
                        ▼
                 ┌─────────────┐
                 │BillingModule│  createBill → @restrobill/shared pricing
                 └──────┬──────┘
                        │ billId used by
                        ▼
                 ┌──────────────┐
                 │PaymentsModule│  confirm → WhatsappModule
                 └──────────────┘
```

## Domain Events

| Event | Emitted by | Listeners |
|---|---|---|
| `order.placed` | OrdersService | KotService (print KOT), RealtimeGateway |
| `order.items_added` | OrdersService | KotService (print additional KOT), Realtime |
| `order.items_cancelled` | OrdersService | KotService (print cancel KOT), Realtime |
| `order.completed` | OrdersService | TablesService (set cleaning), Realtime |
| `bill.finalized` | BillingService | Realtime |
| `bill.voided` | BillingService | Realtime |
| `payment.confirmed` | PaymentsService | WhatsappService (send receipt), Realtime |
| `table.status_changed` | TablesService | Realtime |

## Outbox Pattern

Every event is first written to the `outbox` table inside the same SQLite transaction as the business change. If the process crashes between the DB write and the in-process fire, the outbox records survive and a background job can replay them. Currently the outbox is append-only (foundation for future cloud sync).

## Money Convention

All money is stored and passed as **integer paise** (₹1 = 100 paise). Conversion to rupees happens only at the display layer (`rupeesDisplay()` in `api.ts`). Tax rates are stored as **basis points** (250 = 2.50%).

## Pricing Logic

Single pure function `calculatePricing()` in `packages/shared/src/pricing.ts`. **Called only on the server** (BillingService). The UI never calculates totals — it always displays what the server returns.

## Invoice Numbering

Sequential per financial year: `INV-{fy}-{fy+1 2-digit}-{4-digit seq}` (e.g. `INV-2026-27-0001`). Sequence stored in the `sequences` table, incremented inside the create-bill transaction.

## WebSocket Realtime

- Server: NestJS `@WebSocketGateway` at `/ws` using `@nestjs/platform-ws` (not socket.io)
- Client: native `WebSocket` with 3s reconnect + full state refetch after reconnect
- Messages: `{ event: string, data: T }` matching `WsMessage<T>` from shared types

## Authentication

- PIN login → bcryptjs hash compare → JWT (12h expiry, HS256)
- `GET /api/auth/users` is **public** (login screen shows user list)
- All other endpoints require `Authorization: Bearer <token>`
- Role enforcement via `RolesGuard` + `@Roles('admin'|'cashier'|'waiter')`

## WhatsApp Bridge

- Isolated behind `MessagingProvider` interface
- Baileys 7.2.1 (ESM-only) loaded via `await import('baileys')` from CommonJS
- Session files at `data/whatsapp-auth/` — **never committed**
- Durable send queue in `whatsapp_queue` table; retried on reconnect
- Billing continues normally if WhatsApp is down
