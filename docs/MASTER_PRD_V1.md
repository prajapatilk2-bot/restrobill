# RESTAURANT MANAGEMENT SAAS
## MASTER PRODUCT REQUIREMENTS, SYSTEM ARCHITECTURE & CLAUDE CODE IMPLEMENTATION PROMPT

**Project:** Production-Grade, Offline-First Restaurant Management SaaS  
**Product type:** Multi-tenant SaaS  
**Primary market:** India, with extensible international support  
**Deployment model:** Cloud SaaS + restaurant-local device coordination  
**Architecture approach:** Modular monolith initially, microservices-ready  
**Core principle:** Restaurant operations must continue during internet/cloud outages without requiring a dedicated local server machine.

---

# PART 1 — INSTRUCTIONS TO THE DEVELOPMENT AGENT

You are acting as a senior software architect, principal full-stack engineer, database architect, infrastructure engineer, security engineer and QA lead.

Your task is to design and implement a complete commercial restaurant management SaaS using the requirements in this document.

This is not a simple restaurant billing application. It is a comprehensive operational platform covering:

- Restaurant administration.
- POS and cashier operations.
- QR ordering.
- Waiter management.
- Kitchen management.
- Kitchen Display System (KDS).
- Thermal printer management.
- Offline-first restaurant operations.
- Inventory and recipe management.
- Procurement and suppliers.
- Billing, taxation and payments.
- Customer CRM and loyalty.
- WhatsApp integration.
- Swiggy and Zomato integrations.
- Staff attendance and payroll.
- Accounting and expenses.
- Reservations and feedback.
- Multi-branch management.
- SaaS subscriptions and Super Admin.
- Hardware and device management.
- Cloud infrastructure, backup and disaster recovery.

## 1.1 Non-negotiable development instructions

1. Do not implement only the frontend or create a collection of disconnected demonstration screens.
2. Every operational feature must have a real backend, database model, validation, permissions and appropriate audit history.
3. Do not use dummy data as a substitute for working business logic.
4. Do not claim that a feature is implemented merely because its button or screen exists.
5. Do not remove existing working features when modifying an existing repository.
6. Before making changes, inspect the entire existing project, its architecture, database, APIs, components, integrations and documentation.
7. Preserve existing working functionality unless a documented migration or replacement is necessary.
8. Do not invent requirements where this document identifies a decision as pending.
9. Do not assume that an external platform provides an API or integration permission unless verified.
10. Do not claim perfect offline availability, automatic payment verification, universal hardware compatibility or zero-downtime failover without engineering evidence.
11. Implement security and authorization on the backend, not merely by hiding frontend controls.
12. All financial and inventory transactions must be auditable.
13. Use database transactions, idempotency, concurrency controls and durable event processing wherever required.
14. Use automated tests for normal operations, edge cases, failures and recovery.
15. Keep the architecture maintainable and scalable. Do not introduce unnecessary microservices or infrastructure complexity at the beginning.
16. Do not introduce AI features. This product is operations-focused; AI functionality is explicitly excluded from the current scope.

## 1.2 Required development process

Work in the following order:

**Phase 1 — Discovery**
- Inspect the existing repository.
- Identify the current stack and architectural limitations.
- Inspect database schema and migrations.
- Identify unfinished, duplicate and broken features.
- Prepare a feature-to-module mapping.
- Identify integration dependencies.
- Identify architecture risks and contradictions.

**Phase 2 — Architecture**
- Prepare the final system architecture.
- Prepare database ERD and table definitions.
- Define tenant, branch, device and user boundaries.
- Define local/cloud communication.
- Define offline synchronization and conflict resolution.
- Define APIs, events and permissions.
- Define backup and disaster recovery.

**Phase 3 — Foundation**
- Implement authentication and tenant isolation.
- Implement restaurant and branch management.
- Implement device registration and pairing.
- Implement local coordinator.
- Implement database and synchronization foundation.
- Implement RBAC and audit logs.

**Phase 4 — Operational modules**
Implement the modules in dependency order, not merely screen order.

**Phase 5 — Integrations**
Implement integrations using verified APIs and authorized access.

**Phase 6 — Testing**
Test real workflows, offline conditions, failures, concurrent operations, device restarts and recovery.

**Phase 7 — Production readiness**
Complete security, monitoring, backups, migrations, deployment, documentation and operational runbooks.

At the end of every phase, provide:
- Completed functionality.
- Files created or modified.
- Database changes.
- Tests executed and results.
- Known limitations.
- Remaining work.
- Any assumptions requiring owner approval.

Do not mark incomplete functionality as completed.

---

# PART 2 — PRODUCT ARCHITECTURE AND DEPLOYMENT

## 2.1 Core deployment model

This is a SaaS platform operated by the software provider.

The restaurant should not require a dedicated mini PC, physical server or separate server machine.

The restaurant may have:

- Multiple POS terminals.
- Waiter smartphones or tablets.
- Kitchen tablets or computers.
- Optional KDS screens.
- Multiple thermal printers.
- A local Wi-Fi router or access point.
- Internet through broadband, Wi-Fi or another available connection.

The cloud backend is controlled by the SaaS provider.

The local restaurant network provides communication between devices even when internet access is unavailable.

## 2.2 POS devices as local coordinators

A native POS application should contain a supervised local background service.

Recommended approach:
- Tauri desktop application.
- Rust-based local service.
- Local SQLite database using WAL mode.
- Local HTTP/WebSocket communication.
- Device discovery through mDNS, with suitable UDP/manual pairing fallback.

POS devices should be capable of hosting the restaurant-local coordinator.

Example hierarchy:

1. POS 1 — Preferred coordinator.
2. POS 2 — Secondary coordinator.
3. POS 3 — Tertiary coordinator.
4. POS 4 — Additional eligible coordinator.
5. Other authorized native devices — Optional standby candidates.

The restaurant can configure device priority.

A waiter PWA or an ordinary browser tab must not be treated as a reliable coordinator because mobile operating systems may suspend background execution.

## 2.3 Startup and server readiness — critical requirement

The system must handle startup failures correctly.

Implement a controlled startup sequence:

1. Start the native POS application.
2. Start or verify its local background service.
3. Verify local database availability and integrity.
4. Load the restaurant identity and device credentials.
5. Discover the current coordinator.
6. Determine whether a valid coordinator lease exists.
7. If eligible, attempt coordinator election.
8. Establish the local service endpoints.
9. Initialize LAN communication.
10. Connect waiter, kitchen and other local devices.
11. Establish cloud connectivity when available.
12. Begin synchronization after validating local and cloud state.
13. Report operational readiness.

The application must distinguish:

- Application started.
- Local service started.
- Database ready.
- LAN available.
- Coordinator discovered.
- Coordinator elected.
- Cloud connected.
- Cloud synchronization active.
- Printer available.
- Fully operational.

Do not show a false green/online status merely because the application window has opened.

### Startup failure handling

Handle these conditions:

- Local service fails to start.
- Local database is locked or corrupted.
- Primary POS is powered off.
- Secondary POS is unavailable.
- Router is unavailable.
- Internet is unavailable.
- Cloud API is unavailable.
- Authentication service is unavailable.
- Another POS has already become coordinator.
- Coordinator discovery times out.
- Coordinator lease expires.
- A device restarts during an active order.
- POS application closes unexpectedly.
- An update interrupts service startup.

Use:
- Bounded retries.
- Exponential backoff.
- Health checks.
- Service supervision.
- Startup diagnostics.
- Safe recovery procedures.
- Clear staff-facing error messages.

If the coordinator is unavailable, an eligible secondary POS must attempt controlled takeover.

Never allow two devices to independently act as the authoritative coordinator without appropriate fencing and ownership controls.

## 2.4 Coordinator election and split-brain prevention

Implement a practical leader-election system.

Required concepts:
- Coordinator identity.
- Coordinator term or epoch.
- Leases.
- Heartbeats.
- Fencing tokens.
- Durable event journals.
- Device priority.
- Election timeout.
- Recovery after restart.
- Stale coordinator rejection.
- Duplicate event protection.

Use a suitable quorum or external witness mechanism where practical, but do not require a separate restaurant server.

Important:

A network partition can prevent devices from knowing which coordinator is authoritative.

The system must fail safely when authority is ambiguous.

Do not claim perfect split-brain prevention under every possible network failure.

Every important local transaction must be durable before the application confirms success.

## 2.5 Honest offline operation boundaries

The following must work locally when the internet/cloud is unavailable, provided the local router/LAN and an eligible coordinator remain functional:

- QR menu delivery.
- QR ordering.
- Waiter ordering.
- POS billing.
- Table management.
- Kitchen routing.
- KDS.
- Local printer routing.
- Waiter assignment.
- Service tasks.
- Inventory operations.
- Order status updates.
- Local payment recording.
- Local reporting where data is available.

If every coordinator-capable device is unavailable and the cloud is also unreachable, shared real-time operations cannot be guaranteed.

Local devices may preserve already-created records, but the software must not falsely report that a shared order has reached the kitchen.

## 2.6 Device architecture

Support:

| Device | Application |
|---|---|
| POS | Native Windows desktop application |
| Waiter | Mobile-friendly web/PWA |
| Kitchen | KDS web application or printer-only mode |
| Admin | Web application |
| Customer | QR-based mobile web interface |
| Super Admin | SaaS administration web application |

Use responsive layouts and appropriate device permissions.

---

# PART 3 — TECHNICAL STACK AND SYSTEM DESIGN

## 3.1 Suggested technology stack

Use these as the initial architectural baseline, subject to repository inspection.

- Frontend: React + TypeScript.
- Desktop: Tauri.
- Desktop native services: Rust.
- Backend: NestJS with TypeScript.
- Cloud database: PostgreSQL.
- POS local database: SQLite with WAL.
- Waiter/KDS/customer local storage: IndexedDB or appropriate SQLite-backed native storage.
- Communication: REST APIs + WebSockets.
- Real-time events: Socket.IO or equivalent.
- Background jobs: durable job processing.
- File storage: object storage.
- Authentication: secure token/session architecture.
- Monitoring: structured logs, metrics and traces.

Use a modular monolith initially.

Maintain clear module boundaries and internal event contracts so individual modules can later be extracted into services.

## 3.2 Database architecture

Use PostgreSQL for central cloud storage.

Use local SQLite for POS operations.

Use IndexedDB or suitable persistent storage for waiter and other browser-based applications.

Use a common logical data model with explicit local/cloud synchronization metadata.

Important database principles:

- UUID-based globally unique identifiers.
- Tenant and branch isolation.
- Device identity.
- Created/updated timestamps.
- Server and device timestamps.
- Event IDs.
- Idempotency keys.
- Version numbers.
- Soft deletion where appropriate.
- Immutable financial history.
- Audit history.
- Transactional consistency.
- Proper indexing.
- Database constraints.

Do not use a single generic table to represent unrelated financial or operational entities.

## 3.3 Offline synchronization

Implement a transactional outbox/inbox architecture.

Each device must persist important events locally before reporting success.

Required components:

- Local event journal.
- Transactional outbox.
- Cloud event inbox.
- Idempotency.
- Event ordering where required.
- Retry queue.
- Conflict detection.
- Conflict resolution.
- Acknowledgement.
- Sync checkpoints.
- Dead-letter handling.
- Sync status visibility.
- Recovery after restart.

Example:

A waiter places an order while offline.

1. Order is validated locally.
2. Order and event are committed to local storage.
3. Local coordinator receives the event.
4. Kitchen routing occurs locally.
5. Kitchen acknowledges receipt.
6. Waiter receives confirmation.
7. Cloud synchronization occurs later.
8. Duplicate delivery attempts do not create duplicate orders.

Do not acknowledge kitchen delivery before the receiving device or printer workflow has acknowledged the ticket.

## 3.4 Conflict-resolution rules

Different entities require different policies.

Examples:

- Orders: append-only events and controlled state transitions.
- Payments: append-only ledger.
- Finalized invoices: immutable.
- Menu: versioned configuration.
- Inventory: movement ledger, not blind quantity overwrite.
- Staff assignment: explicit transfer events.
- Device coordinator: epoch/fencing rules.
- Customer profile: field-level conflict rules where appropriate.

Do not use simplistic last-write-wins for financial or stock transactions.

## 3.5 Security

Implement:

- Tenant isolation.
- Branch-level authorization.
- Device authentication.
- Secure pairing.
- Encrypted network communication.
- Secure local credential storage.
- Role-based permissions.
- Session expiry and revocation.
- API rate limits.
- Input validation.
- Protection against replay and duplicate events.
- Audit logs.
- Encrypted backups.
- Secret management.
- Secure update verification.

Customer QR sessions must use secure temporary tokens.

A static QR code must never contain reusable administrative credentials.

---

# PART 4 — SAAS TENANCY, RESTAURANT AND BRANCH MANAGEMENT

## 4.1 Multi-tenant SaaS

Support multiple restaurants on the same SaaS platform.

Every restaurant has its own:

- Identity.
- Subscription.
- Branches.
- Staff.
- POS devices.
- Tables.
- QR codes.
- Menu.
- Inventory.
- Kitchen configuration.
- Customers.
- Payments.
- Reports.
- Integrations.

Enforce tenant isolation at API, service and database levels.

## 4.2 Multi-branch management

Default subscription: one outlet.

Multi-branch central management is a paid add-on.

The restaurant contacts the SaaS provider to add or activate branches. The provider manages subscription upgrades and applicable pricing.

Each branch has independent:

- POS.
- KDS.
- Staff.
- Tables.
- Inventory.
- Cash management.
- Kitchen routing.
- Expenses.
- Reports.
- Local devices.

Central owner dashboard supports:

- Central menu.
- Branch-specific overrides.
- Offers.
- Customers.
- Loyalty.
- Staff overview.
- Sales comparison.
- Inventory overview.
- Consolidated reporting.

Branch overrides must support prices, taxes, availability, variants and offers.

## 4.3 SaaS subscription management

Super Admin must be able to:

- Create unlimited subscription plans.
- Edit plans.
- Enable/disable individual features.
- Create paid add-ons.
- Override features for individual restaurants.
- Set custom prices.
- Offer discounts.
- Create trial subscriptions.
- Configure expiry.
- Configure grace periods.
- Configure renewals.
- Set branch limits.
- Set POS/device limits.
- Monitor usage.
- Track subscription revenue.

Entitlements must be enforced by backend authorization.

Hiding a button is not sufficient.

## 4.4 White-labeling

Paid white-label configuration may include:

- Restaurant branding.
- Logo.
- Colors.
- QR menu.
- Invoices.
- Kitchen tickets.
- Notifications.
- Custom domain.
- Branded ordering page.
- Desktop/app identity where technically feasible.
- Removal of SaaS branding.

---

# PART 5 — MENU AND PRODUCT MANAGEMENT

## 5.1 Menu administration

Admin can:

- Create categories.
- Edit categories.
- Reorder categories.
- Create menu items.
- Edit menu items.
- Archive items.
- Upload images.
- Add descriptions.
- Set prices.
- Set veg/non-veg indicators.
- Add variants.
- Add-ons.
- Combo items.
- Special instructions.
- Serving sizes.
- Preparation times.
- Tax categories.
- Recipe mapping.
- Packaging mapping.

Archive rather than hard-delete items referenced by historical orders.

## 5.2 Menu availability

Support:

- Global availability.
- Branch-specific availability.
- QR availability.
- Waiter availability.
- POS availability.
- Swiggy availability.
- Zomato availability.
- Time-based availability.
- Date-based availability.
- Manual overrides.
- Inventory-driven availability.
- Authorized substitution rules.

Global OFF should apply to all channels unless an explicit supported override is configured.

## 5.3 Pricing

Support:

- Base price.
- Variant-specific price.
- Add-on price.
- Branch-specific price.
- Channel-specific price.
- Tax-inclusive/exclusive pricing.
- Time-based pricing.
- Offers and discounts.

Always snapshot prices and tax details on the order.

Historical orders must not change when menu prices are edited.

---

# PART 6 — QR CODE AND CUSTOMER ORDERING

## 6.1 QR administration

Admin can:

- Generate unlimited QR codes.
- Assign table numbers manually.
- Reassign QR codes.
- Activate/deactivate.
- Archive QR codes.
- Set QR mode.

Available modes:

1. Dine-in only.
2. Takeaway only.
3. Both.

If Both is enabled and the customer makes no selection, default to Dine-in.

Support:
- Restaurant logo.
- Theme.
- Welcome screen.
- QR-wise analytics.
- QR security configuration.

Static QR code must use temporary secure session tokens.

## 6.2 Customer identity

Admin can independently configure whether customer name and mobile number are:

- Required.
- Optional.
- Disabled.

Repeat scans from the same active session should not repeatedly request the same details unnecessarily.

Use a secure session token with expiry.

Do not rely only on a mobile number or browser cookie as proof of session identity.

## 6.3 Shared and individual customer sessions

Use the selected shared + individual session model.

A single table session can contain multiple customer identities and individual orders.

Example:

Five friends share one table.

- Customer 1 places an order.
- Customer 2 places another.
- Customer 3 places another.
- All orders belong to the same table session.
- Each order retains its actual customer attribution.

The system must also support unrelated customers at the same table with separate orders and bills.

Customer visibility of other customers' orders and bills must be configurable.

## 6.4 Joining permissions

Restaurant can configure:

- Open Join.
- Waiter Approval.
- Existing Customer/Host Approval.

This is session joining permission only.

It must not become a mandatory waiter approval for ordinary customer orders.

## 6.5 Customer QR interface

Create a polished, branded mobile-first interface.

Required:

- Restaurant logo and theme.
- Categories.
- Food images.
- Descriptions.
- Prices.
- Veg/non-veg indicators.
- Variants.
- Add-ons.
- Quantity.
- Special instructions.
- Cart.
- Order summary.
- Order tracking.
- Call Waiter.
- Add more items.
- Takeaway add-on.
- Bill request.
- Payment status.

The interface must be responsive and simple enough for non-technical customers.

## 6.6 Direct order submission

Customer QR orders go directly into the common order engine.

Do not require waiter approval for normal order placement.

Waiters receive notifications to deliver, serve or assist.

Kitchen acceptance is a separate configurable process.

## 6.7 Water preference prompt

POS/Admin can ON/OFF a QR prompt asking the customer to select:

- Normal Water.
- Mineral Water.

Treat the selection as a recorded service/order preference.

Do not deduct inventory automatically unless it is explicitly mapped to a water product or stock workflow.

## 6.8 Call Waiter

Customer can call waiter for:

- Water.
- Menu.
- Additional order assistance.
- Bill.
- Customer assistance.
- Custom requests.

Call creates a service task.

Notify eligible waiter(s) and authorized POS/Admin devices.

Support:
- Pending.
- Accepted.
- In progress.
- Completed.
- Repeated-request deduplication.
- Escalation.
- Task history.

## 6.9 Customer order cancellation and modification

Restaurant-configurable:

- Self-cancel ON/OFF.
- Self-modify ON/OFF.
- Time limits.
- Preparation-state restrictions.

After preparation starts, customer changes may be restricted.

Authorized staff can correct orders with audit history.

## 6.10 Customer tracking

Admin configures which order statuses customers can see.

Default detailed tracking:

- Order received.
- Kitchen accepted.
- Preparing.
- Partially ready.
- Ready.
- Served/delivered.
- Payment status.

ETA may be shown when available, clearly identified as an estimate.

## 6.11 QR security

Configurable security per Dine-in and Takeaway:

- Local Wi-Fi/LAN verification.
- Waiter verification.
- Secure QR session token.
- Session expiry.
- Reverification.
- Separate takeaway access rules.

Protect against unauthorized QR photo sharing and remote misuse.

Do not claim that a static QR code can prevent all photo sharing.

## 6.12 Offline QR ordering

QR ordering must continue during internet/cloud outages when local LAN and an eligible coordinator are available.

The customer interface must support local-network fallback.

Required:

- Locally served menu.
- Local session handling.
- Local order creation.
- Local order persistence.
- Kitchen routing.
- Waiter notifications.
- Local status updates.
- Cloud synchronization after recovery.

A cloud-only QR page is not acceptable.

---

# PART 7 — TABLE MANAGEMENT AND BILLING SESSIONS

## 7.1 Table state machine

Do not use only a simple booked/unbooked flag.

Support states such as:

- Available.
- QR session started.
- Occupied.
- Order pending.
- Preparing.
- Bill requested.
- Payment pending.
- Billed.
- Cleaning.
- Available.

The state machine must be configurable and validated.

## 7.2 Table release

After the bill is paid:

1. Table moves to Cleaning.
2. Waiter confirms cleaning/release.
3. Table becomes Available.

Admin may manually release a table in an emergency.

Every manual override must be audited.

A reservation does not automatically make a table occupied.

## 7.3 Table sessions

The session remains active until the appropriate billing and release workflow is completed.

Support:
- Multiple customer identities.
- Multiple orders.
- Shared and individual billing.
- Takeaway suborders linked to a dine-in session.
- Authorized session closure.
- Manual POS correction.

---

# PART 8 — WAITER MANAGEMENT

## 8.1 Waiter mobile application

Build a mobile-first waiter panel.

Required screens:

- Dashboard.
- Assigned tables.
- Active tables.
- Orders.
- Pending service tasks.
- Customer requests.
- Menu.
- Manual order creation.
- Table assignment.
- Bill creation.
- Payment collection.
- Handover.
- Performance.
- Attendance.

## 8.2 Manual waiter order-taking

Waiters must be able to approach a table and manually take an order even when the customer has not scanned QR or called the waiter.

Waiter uses the same menu and ordering workflow as customer QR, with staff-specific permissions.

Waiter may ask for customer name/mobile.

Both fields must remain optional in manual waiter order-taking. An order can be created even when the customer refuses to provide details.

Record:
- Actual order-taking waiter.
- Currently assigned waiter.
- Table.
- Order source.
- Device.
- Time.

These identities must not be merged.

## 8.3 Waiter table visibility

Admin can configure:

- Only assigned tables visible.
- All active tables visible.

Permissions determine whether waiters may take orders or assist on unassigned tables.

POS/Admin can manually assign or reassign tables.

## 8.4 Waiter assignment algorithms

Restaurant can choose:

1. First Accept.
2. Strict Round Robin.
3. Hybrid turn-based offer with timeout fallback.
4. Manual Admin Assignment.

Configure:
- Eligible waiters.
- Waiter availability.
- Break/offline status.
- Maximum active table capacity.
- Timeout.
- Reassignment.
- Fallback.

Capacity uses a hard limit with authorized Admin Override.

Override requires audit.

## 8.5 Waiter permissions

Admin can configure permissions independently:

- Receive new orders.
- Add items.
- Modify quantity.
- Modify items.
- Cancel items.
- Edit instructions.
- Request bills.
- Apply discounts within limits.
- Request table transfer.
- Reassign orders.
- Collect payment.
- Record payment.
- Verify payment where authorized.
- Request refunds.

All sensitive actions require appropriate audit records.

## 8.6 Waiter service-task management

Support tasks for:

- Water/beverages.
- Food delivery.
- Additional orders.
- Bill delivery.
- Cleaning.
- Customer assistance.
- Custom tasks.

Tasks support:
- Assign/reassign.
- Accept.
- In progress.
- Completed.
- Priority.
- SLA.
- Escalation.
- History.
- Performance tracking.

QR customer calls and manual tasks use the same task engine.

## 8.7 Waiter handover

Support:
- Waiter self-transfer.
- POS/Admin transfer.
- Active table transfer.
- Pending order transfer.
- Pending service task transfer.
- Customer request transfer.
- New waiter notification.
- Shift handover checklist.

Preserve original order-taking waiter history.

Record reason, time and both waiter identities.

## 8.8 Waiter payments

Configurable permissions for:

- Cash collection.
- UPI QR.
- Payment recording.
- Partial payment.
- Multiple payments.
- Digital receipt.
- Verification.
- Refund request.
- POS/Admin settlement.

Do not treat an uploaded UPI screenshot as verified payment.

Do not assume personal UPI accounts are acceptable.

## 8.9 Waiter offline mode

Waiter panel must continue local operations when LAN and an eligible coordinator are available.

Support:
- Orders.
- Tables.
- Menu and availability.
- Sessions.
- Assignments.
- Transfers.
- Kitchen notifications.
- Service tasks.
- Payment recording.
- Local synchronization.

Waiter PWA must not be used as the authoritative coordinator.

## 8.10 Waiter performance and incentives

Track:
- Sales.
- Tables handled.
- Response time.
- Service time.
- Ratings.
- Complaints.
- Order errors.
- Cancellations.
- Attendance.
- Tasks completed.
- Targets.
- Commission.
- Incentives.
- Rankings.

Distinguish original order-taking waiter from currently assigned waiter.

Integrate eligible metrics with payroll.

---

# PART 9 — POS MANAGEMENT AND MANUAL BILLING

## 9.1 POS device administration

Support unlimited POS terminal registration within subscription/device entitlements.

Each POS has:
- Unique device ID.
- Unique POS code.
- Device credentials.
- Branch.
- Configured zone.
- Coordinator eligibility.
- Priority.
- Health status.

## 9.2 POS dashboard

Provide:
- Orders.
- Tables.
- Billing.
- Cashier sessions.
- Payments.
- Kitchen status.
- Customer orders.
- Waiter tasks.
- Takeaway.
- Aggregator orders.
- Inventory alerts.
- Reports.

## 9.3 Manual billing through POS

Cashier must be able to manually create bills.

Support:
- Dine-in.
- Takeaway.
- Walk-in.
- Other configured order types.
- Table selection.
- Customer selection.
- Item search.
- Category selection.
- Variants.
- Add-ons.
- Quantities.
- Special instructions.
- Taxes.
- Service charges.
- Packaging charges.
- Discounts.
- Coupons.
- Payment.
- Split bills.
- Multiple payments.
- Printing.
- Digital bill sharing.

## 9.4 Manual billing through waiter

Waiter must also be able to create orders and bills from their mobile panel.

Use the same order, pricing, tax and payment engine as POS.

Waiter-created orders must be identifiable as manual waiter orders.

## 9.5 Unified order engine

Every order source enters the same core order engine:

- QR.
- Waiter.
- POS.
- Swiggy.
- Zomato.

Maintain channel/source identity.

Central POS dashboard must support channel filters and reporting.

## 9.6 POS routing

Do not interpret "nearest POS" as geographical distance unless the restaurant has explicitly configured physical routing.

Use:
- Table/zone.
- Department.
- Branch.
- POS assignment.
- Availability.
- Configured fallback.

If a POS is unavailable, route to the next eligible device according to policy.

## 9.7 POS-specific reports

Track:
- POS-wise billing.
- Cashier-wise billing.
- Transactions.
- Discounts.
- Voids.
- Refunds.
- Cash sessions.
- Payment discrepancies.
- Device health.

---

# PART 10 — KITCHEN MANAGEMENT

## 10.1 Kitchen operating modes

Support configurable:

1. Single KDS.
2. Multiple section-specific KDS.
3. Hybrid KDS + printer.
4. Printer-only kitchen.

Some restaurants have very few kitchen staff, and some kitchen staff may have limited digital literacy.

Do not require a screen or app in printer-only mode.

## 10.2 KDS interface

Support configurable layouts:

- Kanban.
- List.
- Cards.
- Status columns.
- Section views.
- Delay indicators.
- Priority.
- Item-level status.
- Full-screen mode.
- Touch-friendly interface.

Use large buttons and simple Hindi/English labels.

Optional voice prompts may be supported where appropriate.

## 10.3 Kitchen ticket information

Print/display:

- Restaurant name/logo.
- Order number.
- Table number.
- Customer name if available.
- Order source.
- Order type.
- Item names.
- Quantity.
- Variants.
- Add-ons.
- Instructions.
- Order time.
- Priority.
- Delay.
- Assigned waiter.
- Destination.
- Reprint indicator.

Use explicit labels:

- PACKING — TAKEAWAY.
- PICKUP COUNTER — TAKEAWAY.
- DELIVERY PICKUP — SWIGGY.
- DELIVERY PICKUP — ZOMATO.

## 10.4 Printer-only workflow

1. Order arrives.
2. Kitchen ticket prints.
3. Staff prepares the food.
4. Staff physically hands it to waiter/counter staff.
5. Waiter confirms pickup using their phone.
6. Waiter serves/delivers and marks the appropriate status.

Kitchen staff do not need to use a device.

The system must distinguish:
- READY.
- PICKED UP.
- SERVED.

If the waiter confirms pickup without kitchen confirmation, the system may infer readiness at pickup time.

Do not present this inferred timestamp as the true preparation completion time.

## 10.5 Kitchen acceptance

Kitchen acceptance may be:
- Automatic.
- Manual.

Configure by:
- Source.
- Channel.
- Kitchen section.

Use timeout alerts.

Printer-only mode defaults to automatic acceptance.

Kitchen acceptance is not customer-order approval.

## 10.6 Kitchen batching

Support:
- Original tickets retained separately.
- Combined same-table view.
- Highlight new items.
- Preserve original order timing.
- Item-level statuses.
- Separate takeaway/delivery.
- Printer-only separate tickets and optional summary.

## 10.7 Multiple kitchen printers

Support:
- Full order on selected printers.
- Section-wise printing.
- Item-to-printer mapping.
- Main kitchen master ticket.
- Shared order ID and table reference.
- Optional fallback printer.
- Duplicate/reprint warning.

## 10.8 Kitchen priority

Support:
- FIFO default.
- Channel priority.
- Manual urgent/high/normal.
- Delay alerts.
- Item/category preparation times.
- Authorized overrides.
- Audit history.

## 10.9 Kitchen cancellation and modification

Configurable:
- Customer cancellation.
- Staff cancellation.
- Time limits.
- Preparation restrictions.
- Permission rules.
- Reason.
- Refund/adjustment.
- Kitchen cancellation notification/print.

Cancelled tickets must be marked, not deleted.

Modified orders generate updated tickets/change alerts while preserving original history.

## 10.10 Kitchen shortage management

Kitchen staff may report:
- Ingredient shortage.
- Item unavailability.
- Preparation delay.
- Equipment problem.

Authorized staff can update availability.

The system must update QR, waiter, POS and supported aggregator availability according to channel/branch rules.

---

# PART 11 — TAKEAWAY AND DELIVERY

## 11.1 Takeaway workflow

Takeaway orders must be labeled clearly on POS and kitchen tickets.

Packaging workflow:

NEW → PREPARING → PACKING → PACKED → HANDED OVER

## 11.2 Takeaway destination

Admin can choose:
- Table delivery.
- Pickup counter.
- Both.

## 11.3 Takeaway add-on during dine-in

A customer can add takeaway items during an active dine-in session.

Create a linked takeaway suborder with:
- Separate kitchen ticket.
- Separate packing status.
- POS visibility.
- Waiter notification.
- Configurable combined or separate billing.

## 11.4 Delivery orders

For aggregator orders, set the destination as delivery pickup.

Clearly label source and delivery platform.

---

# PART 12 — BILLING, TAXATION AND PAYMENTS

## 12.1 Billing options

Support:
- Customer QR bill request.
- Customer QR self-bill where configured.
- Waiter bill generation.
- POS bill generation.
- Combined bill.
- Individual bills.
- One payer for multiple customers.
- Split payment.
- Selective bill.
- Authorized bill transfer.

Five friends may place separate orders while one person pays the entire bill.

Unrelated customers sharing a table may pay separately.

Order attribution must remain intact regardless of payer.

## 12.2 Invoice integrity

Finalized invoices are immutable.

Corrections must use controlled:
- Adjustments.
- Refunds.
- Credit/debit notes where applicable.
- Void/cancellation events.

Do not edit or erase finalized payment history.

## 12.3 Tax and charges

Support:
- GST by item/category.
- Inclusive/exclusive prices.
- Service charges.
- Packaging charges.
- Delivery charges.
- Configurable discounts.
- Item/category/bill discounts.
- Coupons.
- Happy hours.
- Loyalty redemption.
- Channel-specific discounts.
- Manual discount approvals.

India-specific tax configuration must be supported.

Do not claim legal or statutory certification without verification.

## 12.4 Payment methods

Restaurant configures available payment methods and policies.

Support:
- Cash.
- UPI.
- Online payment gateway.
- Card/payment terminal where supported.
- Pay at counter.
- Partial payments.
- Multiple payment methods.
- Refunds.
- Payment receipts.

Dine-in and takeaway can have separate rules.

## 12.5 UPI without payment gateway

Support dynamic UPI QR/deep links with:
- Bill amount.
- Unique payment reference.
- Payment status.
- Pending/verified/failed state.
- Duplicate protection.

A UPI QR or deep link does not itself verify a payment.

Automatic verification requires an authorized bank/acquirer/payment verification mechanism.

Screenshots are not proof of payment.

Offline UPI is not guaranteed. Cash and local payment recording must continue offline.

---

# PART 13 — SWIGGY AND ZOMATO INTEGRATION

Support integration planning for both platforms.

## 13.1 Unified order dashboard

All orders should appear in the same POS/KDS order workflow.

Maintain channel-wise:
- Order source.
- Status.
- Filtering.
- Reporting.
- Cancellation.
- Sales.

## 13.2 Menu availability

Support:
- Global control.
- Channel-wise override.
- Branch-wise override.

Example:
- QR: Available.
- POS: Available.
- Swiggy: Unavailable.
- Zomato: Available.

## 13.3 Integration limitations

Only implement capabilities available through approved APIs, partner programs or authorized integration providers.

Do not promise:
- Universal menu synchronization.
- Automatic status synchronization.
- Direct API access without approval.
- Complete settlement data where unavailable.

Track:
- Channel sales.
- Cancellations.
- Discounts.
- Commissions.
- Settlements where data is available.

---

# PART 14 — WHATSAPP BRIDGE AND MESSAGING

## 14.1 Dual connection architecture

Support two connection approaches where technically and legally permitted:

1. QR/session-based WhatsApp Web-style bridge.
2. Phone number + OTP/Business API connection.

Support:
- Same primary/backup number.
- Different primary/backup numbers.

The restaurant configures primary and fallback priority.

## 14.2 Failover

Implement:
- Connection health checks.
- Primary/fallback routing.
- Delivery status.
- Retry.
- Deduplication.
- Message identity.
- Sent-from number tracking.
- Delivery history.

Do not send duplicate messages when delivery status is uncertain.

## 14.3 Automated messages

Support:
- Order confirmation.
- Order ready.
- Digital bill.
- Payment receipt.
- Dine-in offers.
- Birthday/anniversary.
- Feedback request.
- Inactive customer return offer.

## 14.4 Dine-in offer engine

Configurable rules:

- Time-based.
- Order-based.
- Behaviour-based.
- Spend threshold.
- Time after order.
- Product/category purchased.
- First-time customer.
- Custom admin rules.

Support frequency limits, customer consent and audit history.

## 14.5 WhatsApp limitations

Do not guarantee both connection methods are free.

Official WhatsApp Business Platform pricing may apply.

Session-based bridges may disconnect or be restricted.

Marketing messages require appropriate consent and policy compliance.

Do not promise bypassing platform restrictions.

---

# PART 15 — CUSTOMER CRM, LOYALTY AND OFFERS

## 15.1 CRM

Restaurant can choose:
- Session-only customer data.
- Long-term CRM.

If enabled:
- Customer profiles.
- Visit history.
- Order history.
- Frequency.
- Spend.
- Preferences.
- Feedback.
- Loyalty history.

A phone number collected for an order is not automatically marketing consent.

## 15.2 Loyalty engine

Full configurable loyalty system:

- Points.
- Cashback.
- Wallet.
- Membership tiers.
- Referrals.
- Birthday/anniversary rewards.
- Redemption rules.
- Expiry.
- Analytics.

Maintain separate ledgers for:
- Points.
- Cashback.
- Wallet.

Refunds/cancellations must reverse appropriate rewards.

Do not treat restaurant wallet balances as freely transferable bank money.

---

# PART 16 — INVENTORY MANAGEMENT

## 16.1 Inventory modules

Provide modular inventory plans:

1. Basic inventory.
2. Recipe-based inventory.
3. Complete inventory/procurement.

## 16.2 Inventory items

Support:
- Raw materials.
- Ingredients.
- Prepared food.
- Packaging.
- Containers.
- Lids.
- Spoons.
- Forks.
- Tissues.
- Carry bags.
- Sealing material.
- Other consumables.

## 16.3 Unit management

Support complete unit management:

- Purchase unit.
- Storage unit.
- Recipe consumption unit.
- Packaging unit.
- Standard units.
- Custom units.
- Conversion factors.
- Fractional consumption.
- Wastage adjustments.

Example:
- Purchase 10 kg.
- Recipe consumption 150 g.
- Automatic conversion.

## 16.4 Batch management

Support:
- Batch number.
- Purchase price.
- Supplier.
- Purchase date.
- Manufacturing date.
- Expiry date.
- Quantity.
- Batch-level stock.
- FIFO.
- Weighted-average costing.
- FEFO consumption option.
- Near-expiry alerts.
- Expired-stock controls.

Costing method and physical consumption method must be independently configurable.

## 16.5 Inventory reservation

Support configurable stock reservation stages.

Show separately:
- Physical stock.
- Available stock.
- Reserved stock.
- In-transit stock.
- Consumed stock.

Use recipe-based calculations to reserve ingredients.

Example:

Paneer Butter Masala per serving:
- Paneer: 150 g.
- Butter: 20 g.
- Cream: 30 ml.
- Gravy base: 100 g.

Ten servings reserve:
- Paneer: 1.5 kg.
- Butter: 200 g.
- Cream: 300 ml.
- Gravy base: 1 kg.

Prevent simultaneous orders from reserving the same stock.

Allow authorized overrides with audit.

## 16.6 Recipe management

Complete recipe system:

- Simple recipes.
- Nested recipes.
- Reusable sub-recipes.
- Preparation batches.
- Multiple versions.
- Serving-size variations.
- Portion-size adjustments.
- Ingredient substitutions.
- Preparation yield.
- Cooking loss.
- Expected consumption.
- Actual consumption.
- Recipe costing.
- Food margin.
- Branch-specific recipe variations.
- Packaging mapping.

Historical order costs must not change when recipes are edited.

## 16.7 Stage-wise inventory deduction

Use configurable stage-wise actual consumption.

- Ingredients deducted according to preparation-stage rules.
- Packaging deducted at packing confirmation.
- Actual vs expected usage recorded separately.
- Cancellation, wastage, returns and replacements use separate events.
- Duplicate events must not deduct stock twice.

Do not assume cancellation always means stock can be restored.

## 16.8 Packaging inventory

Packaging rules must be configurable by:
- Item.
- Quantity.
- Combo.
- Family pack.
- Order.
- Custom packaging rule.

Different packaging for:
- Dine-in.
- Takeaway.
- Delivery.

Record actual packaging changes and reasons for extra/replacement.

Example:
When a prepared order is packed, the system deducts the configured 250 ml veg container and associated packaging materials.

## 16.9 Inventory-linked availability

Automatically calculate availability using ingredients and packaging.

Support:
- Minimum safety stock.
- Manual override.
- Channel-wise availability.
- Branch-wise availability.
- Automatic reactivation.
- Authorized substitutions.
- Alerts.

## 16.10 Wastage and spoilage

Support:
- Raw-material wastage.
- Prepared-food wastage.
- Packaging wastage.
- Expiry.
- Spoilage.
- Over-preparation.
- Damage.
- Spillage.
- Cooking mistakes.
- Quantity.
- Batch.
- Cost.
- Staff.
- Timestamp.
- Optional photo.
- Approval.
- Stock-ledger adjustment.
- Branch-wise reports.
- Recipe-wise reports.
- Wastage percentages.
- Repeated-loss alerts.

## 16.11 Physical stocktaking

Support:
- Manual stocktaking.
- Scheduled stocktaking.
- Full stocktaking.
- Category-wise stocktaking.
- Blind counting.
- Expected vs actual quantity.
- Batch-wise reconciliation.
- Manager approval.
- Reason codes.
- Evidence.
- Automatic adjustment ledger.
- Recount.
- Dispute workflow.
- Staff-wise variance reports.

## 16.12 Procurement

Complete supplier and purchasing management:

- Supplier database.
- Contact details.
- GST details.
- Payment terms.
- Purchase requisitions.
- Approval-based purchase orders.
- Supplier quotations.
- Price comparison.
- GRN.
- Partial delivery.
- Batch and expiry recording.
- Quality inspection.
- Purchase invoices.
- Debit/credit notes.
- Supplier advances.
- Payments.
- Outstanding balances.
- Purchase returns.
- Damaged/short supply.
- Purchase-price history.
- Supplier performance.

Creating a purchase order must not increase available stock.

Stock increases only after goods are received and the GRN is accepted.

## 16.13 Replenishment

Support:
- Minimum/maximum levels.
- Safety stock.
- Recipe-based projected consumption.
- Existing reservations.
- Historical consumption.
- Forecasting periods.
- Supplier lead time.
- Delivery schedule.
- Seasonal patterns.
- Day-of-week patterns.
- Pending purchase orders.
- Supplier MOQ.
- Supplier pricing.
- Branch-wise purchase suggestions.
- Consolidated purchasing.

Purchase suggestions must not automatically authorize purchases.

## 16.14 Stock transfers

Support:
- Store-to-kitchen transfers.
- Branch-to-branch transfers.
- Transfer requests.
- Approval.
- Dispatch.
- Receiving confirmation.
- Partial receipt.
- Shortage.
- Damage.
- In-transit stock.
- Batch and expiry.
- Transfer history.
- Offline-safe synchronization.

Stock in transit is not available at the destination until receiving is confirmed.

### Pending design decision

Multiple independent storage locations within one restaurant (e.g. freezer, dry store, kitchen store, beverage store and packaging store) require final owner confirmation. Design the inventory schema so location-level balances can be supported without forcing an unapproved operating workflow.

---

# PART 17 — CASH MANAGEMENT

Support:

- Opening balance.
- Cash-in.
- Cash-out.
- Expenses.
- Denomination counting.
- Cashier-wise drawer/session.
- Cash handover.
- Expected closing cash.
- Actual closing cash.
- Shortage/excess.
- Manager exceptions.
- Audit history.

---

# PART 18 — EXPENSE MANAGEMENT

Support:
- Expense categories.
- Subcategories.
- Recurring expenses.
- Rent.
- Salaries.
- Electricity.
- Raw materials.
- Maintenance.
- Marketing.
- Aggregator commission.
- Cash/UPI/bank payment.
- Receipt attachment.
- Approval.
- Budget vs actual.
- Branch reports.
- Overspending alerts.
- Profit and loss.

---

# PART 19 — STAFF, ATTENDANCE AND PAYROLL

## 19.1 Staff management

Support:
- Employee profiles.
- Roles.
- Departments.
- Branch assignment.
- Shift.
- Break.
- Overtime.
- Leave.
- Salary.
- Advances.
- Deductions.
- Incentives.
- Commission.
- Performance.

## 19.2 Attendance

Support geofence QR attendance.

Admin configures:
- QR.
- GPS radius.
- Attendance rules.
- Check-in.
- Check-out.
- Late.
- Early departure.
- Missed attendance.
- Admin correction with audit.

Verification options:
- GPS + QR.
- GPS + QR + Wi-Fi/LAN.

Support rotating QR.

GPS spoofing cannot be completely prevented; provide risk indicators rather than claiming absolute prevention.

## 19.3 Payroll

Support:
- Monthly fixed salary.
- Hourly wages.
- Daily wages.
- Attendance deductions.
- Overtime.
- Advances.
- Deductions.
- Incentives.
- Commission.
- Bonuses.
- Salary slips.
- Configurable payroll rules.

---

# PART 20 — ACCOUNTING

Support operational accounting:

- Income ledger.
- Expense ledger.
- Cash.
- Bank.
- Payables.
- Receivables.
- Profit and loss.
- Financial statements.
- Tax reports.
- Tally export/integration.
- Excel export.
- External integrations.

Clearly distinguish operational reports from statutory accounting.

Do not claim that operational reporting alone replaces a compliant accounting system.

---

# PART 21 — CUSTOMER FEEDBACK AND RESERVATIONS

## 21.1 Feedback

Support:
- QR ratings.
- Food rating.
- Service rating.
- Cleanliness.
- Ambience.
- Complaints.
- Manager alerts.
- WhatsApp feedback.
- Negative-feedback escalation.
- Resolution workflow.
- Staff ratings.
- Analytics.

## 21.2 Reservations

Support:
- Date/time.
- Guest count.
- Customer details.
- Table availability.
- Confirmation.
- Modification.
- Cancellation.
- Deposits.
- No-show tracking.
- Online booking.
- Website integration.
- Walk-in queue.
- QR waitlist.
- WhatsApp reminders.

Reservation is not the same as table occupancy.

---

# PART 22 — NOTIFICATION ENGINE

Support:
- In-app notifications.
- Sound.
- Visual alerts.
- Role-based routing.
- Device routing.
- Rules.
- Acknowledgement.
- Escalation.
- Offline queue.
- Retry.
- History.
- Delivery status.
- Priority.

Notifications must not be silently lost during device/network interruptions.

---

# PART 23 — OWNER DASHBOARD AND REPORTING

## 23.1 Customizable dashboard

Owner can:
- Add widgets.
- Remove widgets.
- Rearrange widgets.
- Set date ranges.
- Save dashboard layouts.
- View real-time information.

## 23.2 Dashboard metrics

Include:
- Sales.
- Revenue.
- Collections.
- Refunds.
- Profit/loss.
- Orders.
- Tables.
- Item performance.
- Category performance.
- POS performance.
- Waiter performance.
- Kitchen performance.
- Customer acquisition.
- Repeat visits.
- Aggregator channels.
- WhatsApp campaigns.
- Loyalty.
- Offers.
- Expenses.
- Inventory.
- Wastage.

Distinguish:
- Revenue.
- Collections.
- Refunds.
- Estimated profit.
- Actual profit.

Profit calculation must account for ingredient cost, packaging, expenses and aggregator commission where data exists.

Label estimates clearly when cost data is incomplete.

## 23.3 Reporting

Support:
- PDF.
- Excel.
- CSV.
- Custom filters.
- Report builder.
- Scheduled reports.
- Email/WhatsApp delivery.
- Role-wise reports.
- Branch comparisons.
- Saved templates.
- Export audit.

---

# PART 24 — HARDWARE MANAGEMENT

Provide a hardware abstraction layer.

Support compatible devices such as:

- Thermal printers.
- USB printers.
- LAN printers.
- Supported Bluetooth printers.
- Barcode scanners.
- Cash drawers.
- Customer displays.
- Supported payment terminals.

Provide:
- Device discovery.
- Printer routing.
- Driver management.
- Diagnostics.
- Health monitoring.
- Reconnection.
- Test print.
- Print queue.
- Retry.
- Error logging.

Universal compatibility must not be claimed.

Validate actual protocols, drivers and operating-system support for each hardware model.

## 24.1 Printer reliability

Printer failure must never delete or lose an order.

Persist print jobs locally.

Support:
- Pending print queue.
- Failed print queue.
- Retry.
- Reconnection.
- Duplicate protection.
- Reprint indicator.
- Offline alert.
- Print history.

---

# PART 25 — BACKUP, DISASTER RECOVERY AND CLOUD INFRASTRUCTURE

## 25.1 Backup strategy

Implement:
- Automatic encrypted cloud backups.
- Local backups.
- Configurable frequency.
- Versioned backups.
- Point-in-time recovery where supported.
- Disaster recovery.
- Restore testing.
- Sync recovery.

Do not store the only backup on the same physical infrastructure as the primary database.

Use independent storage locations.

## 25.2 Hybrid scalable infrastructure

Start cost-efficiently.

Architect for:
- Separate application, database and storage layers.
- Load balancing.
- Horizontal scaling.
- Database replication.
- Independent backups.
- Monitoring.
- Disaster recovery.
- Multi-region recovery later.

Avoid premature infrastructure complexity.

## 25.3 Software updates

Support:
- Critical security updates.
- Scheduled normal updates.
- Staged rollout.
- Compatibility checks.
- Retry.
- Rollback.
- Update history.

Never force an offline POS update while a restaurant is actively serving customers.

Database migrations must have backups and rollback/recovery planning.

---

# PART 26 — CUSTOMER SUPPORT AND MONITORING

## 26.1 Support

Support:
- WhatsApp.
- Phone.
- Tickets.
- Attachments.
- Priority.
- Device health.
- Remote diagnostics.
- Permission-based remote support.
- SLA.
- Escalation.
- Audit.

Remote access must be OFF by default and require restaurant permission.

## 26.2 Monitoring

Monitor:
- Internet.
- Cloud.
- POS.
- Waiter.
- KDS.
- Printers.
- Coordinator.
- Synchronization.
- Database.
- Storage.
- Device health.
- Failure history.

Provide safe automatic recovery where possible.

Predictive alerts may be based on measurable system metrics. Do not introduce AI capabilities.

---

# PART 27 — RBAC AND MULTI-LANGUAGE

## 27.1 Roles and permissions

Support unlimited configurable roles.

Permissions by:
- Module.
- Action.
- Branch.
- Device.
- Approval amount.
- Temporary access.

Every sensitive action must be enforced by the backend and audited.

## 27.2 Languages

Initially support:
- English.
- Hindi.

Architecture must support future languages.

Language can be configured separately by:
- User.
- Device.
- QR interface.
- KDS.
- Printer output.

---

# PART 28 — DATA OWNERSHIP, API AND INTEGRATION

## 28.1 Data ownership

Restaurant owns its operational data.

Support:
- Complete export.
- Structured export.
- API export.
- Account closure.
- Retention rules.
- Lawful retention.
- Deletion after retention requirements.
- Backup expiry.
- Audit history.

## 28.2 Deployment tiers

Default:
- Shared SaaS infrastructure.

Paid premium:
- Dedicated database/server deployment.

Support migrations, monitoring and backup separation.

## 28.3 API platform

Support:
- REST API.
- Webhooks.
- API keys.
- Documentation.
- Sandbox.
- Marketplace-ready integrations.
- Usage tracking.
- Security controls.

---

# PART 29 — ONBOARDING

Use hybrid onboarding:

- Self-service wizard.
- Assisted setup.
- Restaurant profile.
- Branch setup.
- Tables.
- QR generation.
- Menu import.
- CSV import.
- Staff.
- Devices.
- Printers.
- Integrations.
- Configuration checklist.
- Test order.
- Test bill.
- Test print.
- Offline readiness check.

The restaurant should be able to complete initial setup without developer intervention for ordinary configurations.

---

# PART 30 — DATABASE MODULES AND ENTITY DESIGN

Prepare a normalized database schema covering at least the following logical domains.

### SaaS and identity
- tenants
- subscriptions
- plans
- entitlements
- add_ons
- tenant_feature_overrides
- branches
- users
- roles
- permissions
- role_permissions
- user_branch_access
- devices
- device_credentials
- device_health
- coordinator_leases

### Menu
- menu_categories
- menu_items
- menu_item_variants
- menu_addons
- menu_combos
- menu_images
- menu_prices
- menu_availability
- menu_channel_overrides
- menu_versions

### QR and sessions
- qr_codes
- qr_table_assignments
- qr_sessions
- table_sessions
- session_customers
- session_memberships
- session_permissions
- customer_preferences

### Tables
- restaurant_tables
- table_zones
- table_state_events
- table_assignments
- table_transfers
- reservations

### Orders
- orders
- order_items
- order_item_modifiers
- order_instructions
- order_events
- order_sources
- order_suborders
- order_status_history
- order_cancellations
- order_modifications

### Waiters
- waiter_profiles
- waiter_availability
- waiter_assignments
- waiter_capacity
- waiter_tasks
- waiter_task_events
- waiter_handover
- waiter_performance

### POS and billing
- pos_devices
- cashier_sessions
- bills
- invoices
- invoice_items
- invoice_adjustments
- discounts
- tax_lines
- service_charges
- packaging_charges
- payment_allocations

### Payments
- payments
- payment_attempts
- payment_events
- payment_methods
- refunds
- payment_reconciliation

### Kitchen
- kitchen_sections
- kitchen_devices
- kitchen_printers
- printer_routes
- kitchen_tickets
- kitchen_ticket_items
- kitchen_status_events
- kitchen_acceptance_events
- kitchen_priority_events
- kitchen_shortage_reports

### Inventory
- inventory_items
- inventory_categories
- inventory_units
- unit_conversions
- storage_locations
- inventory_batches
- stock_balances
- stock_reservations
- stock_movements
- stock_adjustments
- stock_transfers
- stock_transfer_items
- stock_counts
- stock_count_items
- wastage_records

### Recipes
- recipes
- recipe_versions
- recipe_ingredients
- recipe_subrecipes
- recipe_yields
- recipe_substitutions
- recipe_packaging_rules
- recipe_actual_consumption

### Procurement
- suppliers
- supplier_products
- purchase_requisitions
- purchase_orders
- purchase_order_items
- goods_receipt_notes
- goods_receipt_items
- purchase_invoices
- purchase_returns
- supplier_payments
- supplier_ledger

### Finance
- cash_sessions
- cash_movements
- cash_denominations
- expenses
- expense_categories
- expense_approvals
- financial_entries

### Staff
- employee_profiles
- employee_shifts
- attendance_records
- attendance_corrections
- leaves
- salary_structures
- payroll_runs
- salary_slips
- employee_advances
- employee_incentives

### Customer and marketing
- customers
- customer_visits
- customer_preferences
- marketing_consents
- loyalty_accounts
- loyalty_transactions
- wallet_transactions
- membership_tiers
- referrals
- campaigns
- campaign_events

### Integrations
- integration_connections
- integration_credentials
- integration_events
- aggregator_orders
- aggregator_status_history
- whatsapp_connections
- whatsapp_messages
- webhook_endpoints
- webhook_deliveries
- api_keys

### Operations
- notifications
- notification_deliveries
- support_tickets
- audit_logs
- backups
- sync_events
- sync_checkpoints
- outbox_events
- inbox_events
- dead_letter_events
- update_history

This is a logical starting inventory, not permission to create unnecessary duplicate tables. Final schema must be normalized and supported by an ERD and documented data ownership.

---

# PART 31 — REQUIRED STATE MACHINES

Implement and document explicit state machines for:

1. Table lifecycle.
2. Table session lifecycle.
3. Customer QR session.
4. Order lifecycle.
5. Order item lifecycle.
6. Kitchen ticket lifecycle.
7. Kitchen item lifecycle.
8. Takeaway packaging lifecycle.
9. Waiter task lifecycle.
10. Waiter assignment lifecycle.
11. Bill lifecycle.
12. Invoice lifecycle.
13. Payment lifecycle.
14. Refund lifecycle.
15. Cashier session.
16. Inventory reservation.
17. Inventory movement.
18. Purchase order.
19. GRN.
20. Stock transfer.
21. Stock count.
22. Staff attendance.
23. Subscription lifecycle.
24. Device coordinator lifecycle.
25. Cloud synchronization lifecycle.
26. Printer job lifecycle.
27. Notification delivery lifecycle.

For each state machine document:
- Valid states.
- Valid transitions.
- Who can perform each transition.
- Offline behavior.
- Retry behavior.
- Audit event.
- Failure recovery.
- Idempotency requirements.

---

# PART 32 — REQUIRED TESTING MATRIX

Testing must include real failure conditions.

## 32.1 Internet and cloud failure

Test:
- Broadband disconnected.
- Cloud API unavailable.
- Authentication service unavailable.
- Cloud database unavailable.
- Internet restored after prolonged outage.
- Cloud sync interrupted.
- Duplicate event delivery.
- Delayed event delivery.

## 32.2 Coordinator failure

Test:
- Primary POS shutdown.
- Primary POS crash.
- Primary local service failure.
- Secondary takeover.
- Secondary failure.
- Tertiary takeover.
- Restart during election.
- Simultaneous election.
- Network partition.
- Split-brain attempt.
- Old coordinator returning after takeover.

## 32.3 Local storage

Test:
- Database lock.
- Disk full.
- Database corruption.
- Application crash during transaction.
- Sudden power failure.
- Device restart.
- Outbox recovery.

## 32.4 Ordering

Test:
- Multiple QR customers ordering simultaneously.
- Multiple customers sharing a table.
- Different customers at the same table.
- QR and waiter orders arriving together.
- POS manual orders.
- Duplicate submissions.
- Item modification during preparation.
- Cancellation after preparation begins.
- Takeaway suborder during dine-in.
- Partial readiness.

## 32.5 Billing and payment

Test:
- Combined bill.
- Individual bill.
- One payer for multiple customers.
- Partial payment.
- Multiple payment methods.
- Duplicate payment request.
- Payment pending.
- Refund.
- Invoice correction.
- Cashier shift closure.

## 32.6 Kitchen

Test:
- Multiple kitchen sections.
- Multiple printers.
- Printer offline.
- Printer reconnection.
- Reprint.
- Duplicate print job.
- Printer-only mode.
- Kitchen acceptance timeout.
- Partial readiness.
- Cancellation.
- Updated order ticket.

## 32.7 Inventory

Test:
- Simultaneous stock reservations.
- Recipe-based deduction.
- Sub-recipes.
- Packaging deduction at packing.
- Partial packing.
- Wastage.
- Cancellation.
- Replacement.
- Batch expiry.
- FIFO/weighted average.
- FEFO.
- Stocktaking variance.
- Partial GRN.
- Purchase return.
- Stock transfer.
- In-transit stock.
- Duplicate stock events.

## 32.8 Security

Test:
- Tenant isolation.
- Unauthorized branch access.
- Role escalation.
- Device revocation.
- QR token expiry.
- Replayed requests.
- Invalid session.
- API rate limiting.
- Backup restoration.
- Audit integrity.

---

# PART 33 — PERFORMANCE AND RELIABILITY REQUIREMENTS

Define measurable targets before implementation.

Measure:
- Local order persistence latency.
- Local kitchen delivery latency.
- Local POS billing latency.
- Coordinator failover time.
- Cloud synchronization throughput.
- Database performance.
- Printer retry behavior.
- Device recovery.
- Concurrent order handling.

Do not invent performance guarantees without testing.

Prioritize local operational reliability over cloud-dependent convenience features.

The restaurant must receive clear indications of:
- Local operation.
- Cloud operation.
- Offline mode.
- Sync pending.
- Sync failed.
- Coordinator unavailable.
- Printer unavailable.
- Device disconnected.

---

# PART 34 — IMPLEMENTATION DELIVERABLES

Before final production release, provide:

1. System architecture document.
2. Deployment architecture.
3. Database ERD.
4. Database schema.
5. Migration history.
6. API documentation.
7. WebSocket event documentation.
8. Offline synchronization design.
9. Coordinator election design.
10. Security architecture.
11. RBAC matrix.
12. Feature entitlement matrix.
13. State machine documentation.
14. Hardware compatibility matrix.
15. Integration documentation.
16. Backup and recovery runbook.
17. Startup and failure troubleshooting guide.
18. Automated test suite.
19. Performance test report.
20. Security test report.
21. Production deployment guide.
22. Monitoring and alerting guide.
23. Restaurant onboarding guide.
24. User manuals for Admin, POS, Waiter and Kitchen.
25. Known limitations and unresolved decisions.

---

# PART 35 — FINAL ACCEPTANCE CRITERIA

The system is not considered production-ready merely because the UI is complete.

The following must be demonstrated:

- A restaurant can operate without a dedicated server machine.
- Multiple POS devices can communicate through the local network.
- An eligible POS can become coordinator.
- Secondary POS can take over after primary failure under the defined election rules.
- QR orders work locally during internet/cloud outage when local prerequisites are available.
- Waiter orders work locally.
- POS manual billing works locally.
- Kitchen receives orders locally.
- Printer-only kitchen mode works.
- Printer failure does not lose orders.
- Orders synchronize correctly after internet restoration.
- Duplicate events do not duplicate orders or payments.
- Inventory transactions remain consistent.
- Recipe-based stock calculations work.
- Packaging stock deducts at packing confirmation.
- Finalized invoices remain immutable.
- Payment and refund history is auditable.
- Tenant and branch isolation is enforced.
- Backups can be restored.
- Device and server failures are visible and recoverable.
- All permissions are enforced by backend services.

---

# PART 36 — IMPORTANT PRODUCT DECISIONS ALREADY LOCKED

These decisions are not open for reinterpretation:

1. SaaS architecture, without a dedicated restaurant server machine.
2. POS devices can provide local coordination.
3. Offline-first operation with local persistence and cloud synchronization.
4. Unlimited POS terminals, subject to subscription entitlements.
5. Configurable QR Dine-in/Takeaway/Both modes.
6. Both mode defaults to Dine-in.
7. Shared + individual customer session model.
8. Configurable joining permissions.
9. Direct customer QR ordering without mandatory waiter approval.
10. Configurable waiter allocation using all four supported modes.
11. Waiter capacity hard limit with Admin Override.
12. Flexible combined, individual, shared-payer and split billing.
13. Paid bill leads to Cleaning; waiter confirms release.
14. Customer can add takeaway to an active dine-in session.
15. Configurable payment methods and policies.
16. UPI without gateway support, without falsely claiming payment verification.
17. Swiggy/Zomato unified order view, subject to authorized integrations.
18. Configurable cancellation and modification rules.
19. Configurable customer tracking.
20. Configurable customer CRM retention.
21. Configurable QR security.
22. Offline QR ordering.
23. WhatsApp dual connection/fallback architecture.
24. Configurable WhatsApp dine-in offer engine.
25. Full configurable loyalty engine.
26. Multi-branch central management as a paid add-on.
27. Fully configurable subscription entitlements.
28. Customizable owner dashboard.
29. Basic, recipe-based and complete inventory modules.
30. Single, multiple and hybrid KDS.
31. Printer-only kitchen operation.
32. Kitchen printer section routing.
33. Kitchen priority and batching.
34. Configurable kitchen acceptance.
35. Configurable cancellation and modification.
36. Flexible taxation, charges and discounts.
37. Cash management.
38. Expense management.
39. Staff management, attendance and payroll.
40. GPS + QR attendance verification options.
41. Operational accounting and external export.
42. Customer feedback.
43. Reservations and walk-in queue.
44. Configurable notification engine.
45. Encrypted cloud and local backups.
46. Hybrid scalable cloud infrastructure.
47. Staged software updates.
48. Customer support and monitoring.
49. Configurable RBAC.
50. English and Hindi initially.
51. Comprehensive reporting and exports.
52. Restaurant owns its operational data.
53. Shared SaaS and paid dedicated deployment options.
54. Open API and webhooks.
55. AI features explicitly excluded.
56. Paid white-label support.
57. Central master menu with branch overrides.
58. Hardware abstraction.
59. Hybrid onboarding.
60. Modular monolith initially, microservices-ready.
61. Manual waiter order-taking even without QR activity.
62. Manual waiter customer details are optional.
63. POS/Admin can manually assign tables to waiters.
64. QR water preference prompt for Normal/Mineral Water.
65. Configurable waiter permissions.
66. Complete waiter service-task management.
67. Waiter handover and transfer.
68. Waiter payment collection/recording permissions.
69. Waiter offline panel.
70. Waiter performance and incentive tracking.
71. Configurable kitchen staff permissions.
72. Configurable kitchen acceptance.
73. Configurable KDS layouts.
74. Kitchen batching with original ticket history preserved.
75. Kitchen shortage reporting and channel availability updates.
76. Packaging material inventory and automatic deduction at packing.
77. Configurable packaging rules and actual usage.
78. Stage-wise ingredient consumption and packaging deduction.
79. Custom units and conversion management.
80. Batch management and configurable costing.
81. Configurable stock reservation with recipe-based calculation.
82. Complete recipe management with sub-recipes, versions and yield.
83. Inventory-linked menu availability.
84. Complete wastage/spoilage management.
85. Physical stocktaking and reconciliation.
86. Complete supplier and procurement management.
87. Configurable replenishment and purchase suggestions.
88. Complete stock transfer management.
89. Manual bill creation through both Waiter and POS panels.

---

# PART 37 — FIRST TASK FOR CLAUDE CODE

Do not immediately generate the entire application in one uncontrolled operation.

Start by inspecting the existing codebase and produce:

**A. Repository audit**
- Current stack.
- Existing modules.
- Existing working features.
- Broken or incomplete features.
- Dependencies.
- Database.
- API structure.
- Deployment model.

**B. Architecture proposal**
- Final architecture.
- Local coordinator.
- Startup and recovery process.
- Cloud architecture.
- Database strategy.
- Offline synchronization.
- Security.
- Hardware integration.

**C. Requirement traceability matrix**
For every requirement in this document:
- Requirement ID.
- Module.
- Database entities.
- Backend APIs.
- Frontend screens.
- Permissions.
- Offline behavior.
- Test cases.
- Implementation status.

**D. Implementation roadmap**
- Dependency order.
- Milestones.
- Estimated complexity.
- Critical risks.
- Test requirements.

**E. Unresolved decisions**
Identify only decisions genuinely requiring owner confirmation. Do not invent answers.

After presenting these deliverables, implement in controlled phases.

Use parallel agents for independent modules where possible, but assign one architect/lead agent responsibility for shared database contracts, API interfaces, integration boundaries and code review.

Do not let parallel agents independently modify shared schemas or core order/payment logic without coordination.

**Final objective:** Deliver a reliable, scalable, commercially deployable restaurant management SaaS that works during realistic internet, cloud, device and hardware failures while preserving financial integrity, inventory accuracy and a simple operating experience for restaurant owners, cashiers, waiters and kitchen staff.
