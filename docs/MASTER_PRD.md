RESTAURANT MANAGEMENT SAAS
MASTER PROMPT V2 — AUDITED COMPLETE EDITION
Project: Complete Restaurant Management SaaS
Version: 2.0
Architecture: Offline-first Cloud SaaS with Restaurant-Local Coordination
Primary Market: India
Initial Platforms: Windows POS, Web Admin, Mobile Waiter, Customer QR, Kitchen KDS
Development Approach: Modular Monolith, Microservices-Ready
Primary Objective: Build a commercially deployable restaurant management system that can continue essential operations during internet and cloud failures without requiring restaurants to install or maintain a dedicated physical server.
SECTION 1 — ROLE AND RESPONSIBILITY OF THE DEVELOPMENT AGENT
You are the Principal Software Architect, Senior Backend Engineer, Frontend Architect, Database Architect, Infrastructure Engineer, Security Engineer, Hardware Integration Engineer and QA Lead.
You are responsible for converting this complete specification into a reliable, production-ready SaaS product.
This project is not a basic billing application.
It is a complete restaurant operating system covering:

1. SaaS administration.
2. Restaurant management.
3. Multi-branch management.
4. QR ordering.
5. Customer sessions.
6. Table management.
7. POS billing.
8. Manual waiter ordering and billing.
9. Waiter assignment and management.
10. Kitchen operations.
11. KDS.
12. Kitchen printer-only operations.
13. Thermal printer management.
14. Offline-first architecture.
15. Local device coordination.
16. Cloud synchronization.
17. Inventory.
18. Recipe management.
19. Packaging inventory.
20. Procurement.
21. Supplier management.
22. Cash management.
23. Payment management.
24. Customer CRM.
25. Loyalty and rewards.
26. WhatsApp integration.
27. Swiggy and Zomato integration.
28. Attendance and payroll.
29. Expenses.
30. Accounting.
31. Reservations.
32. Feedback.
33. Reports and analytics.
34. Hardware management.
35. Backup and disaster recovery.
36. Security and permissions.
37. Customer support and monitoring.

1.1 Non-negotiable rules

* Never implement a frontend-only feature and call it complete.
* Every module must have its backend, database, validation, permissions, business rules and tests.
* Do not use dummy data as a replacement for operational logic.
* Do not remove existing working features from an existing repository.
* Inspect the complete existing repository before modifying it.
* Preserve existing APIs and functionality unless an approved migration is required.
* Do not invent features or decisions that the owner has not approved.
* Do not assume third-party APIs are available.
* Do not claim automatic payment verification without a genuine verification mechanism.
* Do not claim that every printer or hardware model is universally compatible.
* Do not claim perfect offline availability under every possible hardware or network failure.
* Do not hide errors from staff.
* Do not silently discard orders, payments, inventory movements or synchronization events.
* Financial records and finalized invoices must be auditable and appropriately immutable.
* Inventory must use a transaction/movement ledger.
* Sensitive actions must be authorized by the backend.
* All critical workflows must be idempotent.
* All critical operations must have failure recovery.
* No AI functionality is to be introduced. AI features are explicitly outside the approved scope.

1.2 Development discipline
Before implementation:

1. Inspect repository.
2. Inspect existing architecture.
3. Inspect database.
4. Inspect APIs.
5. Inspect authentication.
6. Inspect frontend routes and screens.
7. Inspect integrations.
8. Identify existing working features.
9. Identify incomplete features.
10. Identify conflicts and duplicate logic.
11. Prepare a requirements traceability matrix.
12. Prepare implementation phases.

Do not start by generating hundreds of unrelated files.
Use parallel development agents where useful, but maintain one central architecture owner responsible for shared database contracts, APIs, financial logic, order logic, inventory consistency and code review.
SECTION 2 — OVERALL ARCHITECTURE
2.1 Deployment model
The SaaS provider controls the cloud infrastructure.
Restaurants do not need a separate dedicated server, mini PC or physical server machine.
A restaurant may have:

* POS 1.
* POS 2.
* POS 3.
* POS 4.
* Additional POS devices.
* Waiter smartphones.
* Waiter tablets.
* Kitchen computers.
* Kitchen tablets.
* Optional KDS screens.
* Multiple thermal printers.
* Local router/Wi-Fi access point.
* Broadband or other internet connection.

The restaurant's POS devices provide local coordination.
The cloud provides central storage, subscription management, cross-device synchronization, backups, reporting and remote administration.
2.2 Application architecture
Recommended initial architecture:

* React + TypeScript frontend.
* Tauri desktop application.
* Rust native local service.
* NestJS backend.
* PostgreSQL cloud database.
* SQLite local POS database with WAL.
* IndexedDB or appropriate persistent storage for browser-based applications.
* REST APIs.
* WebSockets or Socket.IO.
* Transactional outbox/inbox.
* Durable job processing.
* Object storage.
* Central monitoring and logs.

The initial architecture should be a modular monolith with well-defined domain boundaries.
Do not prematurely create microservices for every module.
SECTION 3 — SERVER-DOWN AND OFFLINE-FIRST ARCHITECTURE
This is the most important engineering component of the entire product.
Do not treat offline support as a simple message saying "Internet disconnected."
The system must have a complete local operating mode, device coordination protocol, failure recovery protocol and synchronization protocol.
3.1 Three operating conditions
Mode A — Normal Cloud + Local Operation

* Cloud is connected.
* POS devices communicate locally.
* Orders are persisted locally and synchronized with cloud.
* Waiter devices connect through the local coordinator.
* Kitchen receives orders locally.
* Printers operate through configured local routing.
* Cloud reports update normally.

Mode B — Cloud/Internet Outage, Local LAN Available

* Cloud unavailable.
* Internet unavailable or unstable.
* Local router and LAN working.
* At least one eligible coordinator-capable POS available.

The restaurant must continue local operations.
Required functions:

* QR menu.
* QR ordering.
* Waiter ordering.
* POS billing.
* Table management.
* Kitchen ticket routing.
* KDS.
* Thermal printing.
* Waiter assignments.
* Service tasks.
* Local customer session handling.
* Local inventory transactions.
* Local payment recording.
* Local reports from available data.

All locally accepted transactions must be stored durably.
Cloud synchronization must resume automatically when connectivity returns.
Mode C — Cloud and Coordinator Unavailable
If the cloud is unavailable and all coordinator-capable devices are unavailable, the system cannot guarantee shared real-time restaurant operations.
The system must:

* Preserve already persisted local data on individual devices.
* Clearly show disconnected status.
* Prevent false kitchen delivery acknowledgements.
* Prevent unsafe duplicate order/payment operations.
* Allow only those operations that can be safely performed and durably recorded on the individual device.
* Reconcile records when communication is restored.

Never claim that every device can continue full shared operation without a communication path.
3.2 Local coordinator hierarchy
POS devices can host the native local coordinator service.
Suggested priority:

1. POS 1 — Primary.
2. POS 2 — Secondary.
3. POS 3 — Tertiary.
4. POS 4 — Fourth.
5. Other authorized native devices — Optional.

Admin can configure eligible devices and priorities.
The system must support unlimited registered POS devices within subscription limits.
Waiter PWA/browser tabs must not be used as authoritative coordinators because mobile operating systems can suspend background execution.
3.3 Local coordinator responsibilities
The coordinator handles:

* Local device discovery.
* Device registration and identity validation.
* Local API endpoints.
* WebSocket communication.
* Order routing.
* Kitchen routing.
* Waiter notification routing.
* Local session management.
* Local event coordination.
* Synchronization queue management.
* Coordinator election.
* Device health monitoring.
* Local status information.

Each device must still maintain its own durable local records.
The coordinator must not become the only copy of restaurant transactions.
3.4 Coordinator election
Implement:

* Coordinator identity.
* Device priority.
* Heartbeats.
* Lease expiry.
* Epoch/term.
* Fencing tokens.
* Election timeout.
* Durable journals.
* Stale coordinator rejection.
* Restart recovery.
* Device rejoining.
* Split-brain handling.

The coordinator must not be changed merely because one heartbeat is missed.
Use configurable failure detection and bounded retry logic.
A new coordinator must establish valid ownership before accepting authoritative shared operations.
Old coordinators must not be able to overwrite newer state after returning.
3.5 Split-brain and network partition handling
A network partition may cause two groups of devices to lose communication.
The system must not allow two independent coordinators to make conflicting financial and inventory decisions as if they were the same authority.
Implement:

* Coordinator epochs.
* Fencing tokens.
* Ownership validation.
* Transaction validation.
* Device-local event journals.
* Conflict detection.
* Reconciliation.
* Safe rejection of stale writes.

If authority cannot be determined, fail safely.
Do not promise perfect availability and perfect consistency in every partition scenario.
3.6 Startup sequence
The POS must not display "Ready" merely because its application window has opened.
Implement this startup sequence:

1. Launch native application.
2. Start local background service.
3. Verify service health.
4. Open local database.
5. Verify database integrity.
6. Load restaurant identity.
7. Load device identity and credentials.
8. Verify device authorization.
9. Discover existing coordinator.
10. Check coordinator lease.
11. Attempt election if appropriate.
12. Establish local API service.
13. Establish WebSocket service.
14. Initialize LAN discovery.
15. Connect other local devices.
16. Check printer availability.
17. Check cloud connectivity.
18. Initialize synchronization.
19. Recover pending local events.
20. Report operational status.

Display separate statuses:

* Application Started.
* Local Service Running.
* Local Database Ready.
* LAN Available.
* Coordinator Discovered.
* Coordinator Active.
* Cloud Connected.
* Synchronization Active.
* Printer Connected.
* Operational.

3.7 Startup failure handling
Handle:

* Background service does not start.
* Database does not open.
* Database corruption.
* Disk full.
* POS credentials invalid.
* Device revoked.
* Router unavailable.
* Internet unavailable.
* Cloud unavailable.
* Coordinator unavailable.
* Lease expired.
* Another coordinator elected.
* Application crash.
* Unexpected shutdown.
* Power failure.
* Update interruption.
* Database migration failure.

Use:

* Supervised service restart.
* Bounded retries.
* Exponential backoff.
* Health checks.
* Local diagnostics.
* Safe startup mode.
* Recovery procedures.
* Human-readable errors.

Never enter an infinite retry loop that freezes POS operations.
3.8 Device discovery
Use:

* mDNS.
* Suitable UDP discovery fallback.
* Known-device registry.
* Manual IP configuration fallback where required.
* Secure pairing.

Handle router restart and changed IP addresses.
Do not permanently depend on one device's old local IP.
Use stable device identities independent of network addresses.
3.9 Device reconnection
When a device reconnects:

1. Authenticate device.
2. Identify tenant and branch.
3. Discover current coordinator.
4. Validate coordinator epoch.
5. Compare local synchronization checkpoints.
6. Recover unsent events.
7. Download missing authorized state.
8. Detect conflicting versions.
9. Apply safe reconciliation.
10. Resume real-time notifications.

Do not blindly overwrite newer data with stale local snapshots.
3.10 Critical transaction recovery
Define recovery behaviour for:
Order submitted before coordinator crash

* Order must already be durable locally.
* Event must have an idempotency key.
* The receiving kitchen must acknowledge delivery.
* New coordinator must recover the event.
* Duplicate retries must not create a second order.

Kitchen received but acknowledgement was lost

* Do not assume the order was never received.
* Use a stable ticket/order identifier.
* Query or reconcile receiving state.
* Prevent duplicate preparation caused by retry.

Payment recorded before crash

* Preserve local payment event.
* Use unique payment reference.
* Reconcile status.
* Never silently create another payment.

Bill generated before crash

* Recover bill/invoice state.
* Prevent duplicate invoice numbers.
* Maintain numbering policy across devices and cloud recovery.
* Never silently overwrite a finalized invoice.

Inventory deduction before crash

* Recover the stock movement event.
* Prevent duplicate deduction.
* Reconcile reservations and consumption.

Print request before crash

* Recover print job state.
* Determine whether acknowledgement exists.
* Use duplicate warning and reprint control.
* Never delete the underlying order because printing failed.

3.11 Offline synchronization
Use:

* Transactional outbox.
* Inbox.
* Idempotency.
* Event IDs.
* Device IDs.
* Tenant IDs.
* Branch IDs.
* Epoch.
* Version.
* Event timestamps.
* Acknowledgements.
* Retry queue.
* Dead-letter queue.
* Checkpoints.
* Conflict resolution.

All important records must be durably persisted before success is reported.
3.12 Sync status interface
Show:

* Online.
* Offline.
* Local-only.
* Sync pending.
* Sync running.
* Sync failed.
* Conflict detected.
* Device disconnected.
* Coordinator unavailable.

Provide authorized staff with pending-event counts and last successful synchronization time.
Do not show "Synced" until the relevant server acknowledgement has actually been received.
3.13 Cloud recovery
After cloud restoration:

1. Verify connectivity.
2. Authenticate.
3. Verify tenant and branch.
4. Resume event upload.
5. Resume event download.
6. Process events idempotently.
7. Resolve conflicts.
8. Verify financial and inventory ledgers.
9. Update synchronization checkpoints.
10. Report completion.

Prioritize operational events appropriately without changing causal order where order matters.
3.14 Database recovery and migrations
Support:

* SQLite WAL.
* Local integrity checks.
* Backup before migration.
* Versioned migrations.
* Safe rollback or recovery.
* Cloud schema compatibility.
* Mixed-version device support during staged rollout.

Never force an incompatible migration on a POS that is actively processing restaurant transactions.
SECTION 4 — QR SYSTEM: COMPLETE TECHNICAL SPECIFICATION
4.1 QR code management
Admin can:

* Generate unlimited QR codes.
* Assign table numbers.
* Reassign table numbers.
* Activate.
* Deactivate.
* Archive.
* Regenerate.
* Configure QR modes.
* Add restaurant branding.
* Add logo.
* Configure welcome screen.
* Configure theme.
* View QR-wise analytics.

QR modes:

1. Dine-in only.
2. Takeaway only.
3. Both.

If Both is selected and the customer does not choose, default to Dine-in.
QR code identity must be independent of its current table assignment.
Reassigning a QR must not alter historical orders or sessions.
4.2 Static QR and temporary session security
Use a static QR containing a non-secret restaurant/QR reference.
After scanning:

* Validate QR.
* Validate active status.
* Determine branch.
* Determine mode.
* Resolve local or cloud ordering endpoint.
* Create or resume secure temporary session.
* Apply security rules.

Do not embed reusable credentials in the static QR.
4.3 QR local and cloud resolution
QR ordering must not depend exclusively on a cloud-hosted page.
Support local-network fallback.
The system must provide an approved local discovery/resolution mechanism.
Possible approaches must be evaluated for:

* DNS.
* Local domain resolution.
* Router configuration.
* QR URL routing.
* Device discovery.
* Browser security.
* HTTPS requirements.
* Mobile compatibility.

Do not assume an arbitrary local HTTP URL will work reliably on every phone.
Document the actual supported deployment mechanism.
4.4 Customer identity
Admin can configure customer name and mobile independently:

* Required.
* Optional.
* Disabled.

During a manual waiter order, both fields are optional.
Customer can refuse to share details and still place an order through the waiter.
4.5 Repeat scan behaviour
If a customer scans again during an active session:

* Detect the existing valid session where possible.
* Do not unnecessarily request the same identity repeatedly.
* Allow adding items.
* Preserve existing order attribution.
* Apply session expiry and security rules.

Do not trust only a cookie or phone number.
Use secure session tokens and expiry.
4.6 Shared and individual customer sessions
Support multiple customers at one table.
Example:
Five friends share one table.

* Each person may place separate orders.
* Every order retains customer attribution.
* All orders may be linked to the same table session.
* One person may pay for all.
* Alternatively, each person may pay separately.

Also support unrelated customers sharing one table with independent order and billing permissions.
4.7 Joining modes
Restaurant can choose:

* Open Join.
* Waiter Approval.
* Existing Customer/Host Approval.

These are joining permissions, not ordinary order approval.
Do not require a waiter to approve normal customer orders.
4.8 Customer visibility
Configure whether customers can see:

* Only their own orders.
* Shared table order summary.
* Other customers' item details.
* Shared bill.
* Payment status.

Respect individual customer privacy and permissions.
4.9 QR order workflow

1. Scan QR.
2. Validate QR.
3. Identify restaurant/branch/table/mode.
4. Create or resume session.
5. Ask configured customer details.
6. Show branded menu.
7. Customer selects items.
8. Select variants/add-ons.
9. Add instructions.
10. Review cart.
11. Submit order.
12. Persist locally/cloud as appropriate.
13. Send to common order engine.
14. Route to kitchen.
15. Route notification to assigned/eligible waiter.
16. Update POS.
17. Receive kitchen acknowledgement.
18. Show customer order status.

No waiter approval is required for ordinary customer order placement.
4.10 Water prompt
POS/Admin can ON/OFF the QR prompt:

* Normal Water.
* Mineral Water.

Record selection as a preference or service request.
Do not deduct stock unless explicitly mapped to a product/recipe.
4.11 Call Waiter
Keep Call Waiter available throughout an eligible active session.
Categories:

* Water.
* Menu.
* Bill.
* Additional order assistance.
* Customer assistance.
* Custom request.

Create a service task.
Notify eligible waiter and authorized POS/Admin.
Support deduplication, acknowledgement, reassignment and escalation.
4.12 QR security
Configurable separately for Dine-in and Takeaway:

* Local Wi-Fi/LAN verification.
* Waiter verification.
* Secure session token.
* Session expiry.
* Reverification.
* Access policy.

Photo-sharing protection should use risk controls, not an impossible guarantee that screenshots can never be reused.
4.13 QR offline workflow
When cloud is unavailable but local LAN and coordinator are working:

* Serve local menu.
* Create/resume local session.
* Submit order locally.
* Route kitchen ticket locally.
* Notify waiter locally.
* Track status locally.
* Persist event locally.
* Synchronize later.

If local coordinator and cloud are both unavailable, do not falsely claim that an order was accepted by the kitchen.
SECTION 5 — TABLE AND SESSION MANAGEMENT
5.1 Table state machine
Support:

* Available.
* QR Session Started.
* Occupied.
* Order Pending.
* Preparing.
* Bill Requested.
* Payment Pending.
* Billed.
* Cleaning.
* Available.

Do not use only a booked/unbooked boolean.
5.2 Table release
After payment:

1. Move table to Cleaning.
2. Waiter confirms cleaning/release.
3. Move table to Available.

Admin emergency manual release is supported with audit.
5.3 Table operations
Support:

* Table assignment.
* Table reassignment.
* Table transfer.
* Table merge where authorized.
* Table split where authorized.
* Session transfer.
* Order transfer.
* Customer transfer rules.
* Billing implications.
* Table occupancy history.

Do not automatically merge customer identities or invoices when tables are merged.
5.4 Reservation distinction
Reservation does not automatically mean table occupancy.
A reservation must be converted into a real table session through an authorized check-in/seating workflow.
SECTION 6 — COMMON ORDER ENGINE
Every source must use the same central business logic:

* QR.
* Waiter.
* POS.
* Swiggy.
* Zomato.

Each order must retain:

* Order ID.
* Tenant.
* Branch.
* Table/session.
* Source.
* Channel.
* Order type.
* Customer.
* Actual order-taking person.
* Currently assigned waiter.
* POS/device.
* Kitchen section.
* Item details.
* Price snapshot.
* Tax snapshot.
* Instructions.
* Status history.
* Payment relationship.

Never confuse the order-taking waiter with the currently assigned waiter.
6.1 Order lifecycle
Use explicit configurable states, including:

* Draft.
* Submitted.
* Received.
* Accepted by kitchen.
* Preparing.
* Partially ready.
* Ready.
* Picked up.
* Served/delivered.
* Cancelled.

Not every channel needs every state.
Maintain a complete event history.
SECTION 7 — WAITER PANEL
7.1 Main interface
Provide:

* Dashboard.
* Assigned tables.
* Active tables.
* All active tables where permitted.
* Orders.
* Service tasks.
* Customer requests.
* Manual ordering.
* Manual billing.
* Payment collection.
* Table transfers.
* Handover.
* Attendance.
* Performance.

7.2 Manual order-taking
Waiter may approach a table without any QR call.
Waiter uses the mobile app with the same menu/order workflow as customer QR.
Customer name/mobile are optional.
Waiter can create:

* Dine-in order.
* Takeaway order.
* Linked takeaway add-on.
* Walk-in order where configured.

Record actual order-taking waiter separately from assigned waiter.
7.3 Table visibility and assignment
Admin configures:

* Assigned tables only.
* All active tables.

Waiter may take an order on unassigned tables only when authorized.
POS/Admin can assign or reassign tables manually.
All assignment actions are audited.
7.4 Waiter allocation
Support all four modes:

1. First Accept.
2. Strict Round Robin.
3. Hybrid turn-based with timeout fallback.
4. Manual Admin Assignment.

Support availability, break, offline state and maximum active table capacity.
Capacity is a hard limit with authorized Admin Override.
7.5 Waiter permissions
Admin configures:

* Receive orders.
* Add items.
* Modify items.
* Modify quantity.
* Cancel items.
* Edit instructions.
* Request bill.
* Apply discounts within limits.
* Request table transfer.
* Reassign orders.
* Collect payments.
* Record payments.
* Verify payments where authorized.
* Request refunds.

7.6 Service tasks
Support:

* Water.
* Beverage.
* Food delivery.
* Additional orders.
* Bill delivery.
* Cleaning.
* Customer assistance.
* Custom tasks.

Task states:

* Pending.
* Assigned.
* Accepted.
* In Progress.
* Completed.
* Reassigned.
* Escalated.

Support priority, SLA and performance history.
7.7 Waiter handover
Support:

* Self-transfer.
* POS/Admin transfer.
* Table transfer.
* Pending order transfer.
* Service task transfer.
* Customer request transfer.
* Shift checklist.

Preserve original order-taking waiter.
7.8 Waiter payment operations
Support configurable:

* Cash collection.
* UPI QR.
* Payment recording.
* Partial payments.
* Multiple payments.
* Digital receipts.
* Payment verification permission.
* Refund request.
* POS/Admin settlement.

Never treat screenshots as verified payments.
7.9 Waiter offline
When LAN and coordinator are available, support local:

* Orders.
* Tables.
* Sessions.
* Assignments.
* Transfers.
* Service tasks.
* Menu availability.
* Kitchen notifications.
* Payment recording.

Do not rely on PWA background execution as a coordinator.
7.10 Waiter performance
Track:

* Sales.
* Tables.
* Response times.
* Service times.
* Customer ratings.
* Complaints.
* Errors.
* Cancellations.
* Attendance.
* Tasks.
* Targets.
* Incentives.
* Commission.
* Rankings.

SECTION 8 — POS PANEL AND MANUAL BILLING
8.1 POS registration
Support unlimited POS devices within subscription entitlements.
Each device has:

* Unique ID.
* POS code.
* Branch.
* Zone.
* Credentials.
* Coordinator eligibility.
* Priority.
* Health status.

8.2 POS dashboard
Include:

* Orders.
* Tables.
* Billing.
* Cashier sessions.
* Payments.
* Kitchen status.
* Waiter tasks.
* QR orders.
* Takeaway.
* Aggregator orders.
* Inventory alerts.
* Reports.

8.3 Manual bill creation through POS
Cashier can manually create:

* Dine-in.
* Takeaway.
* Walk-in.
* Other configured order types.

Support:

* Table selection.
* Customer selection.
* Item search.
* Category selection.
* Variants.
* Add-ons.
* Quantity.
* Instructions.
* Tax.
* Service charges.
* Packaging charges.
* Discounts.
* Coupons.
* Split bills.
* Partial payment.
* Multiple payment methods.
* Printing.
* Digital sharing.

8.4 Manual bill creation through waiter
Waiter must have equivalent manual order and bill creation capabilities within their permissions.
Both waiter and POS must use the same:

* Pricing engine.
* Tax engine.
* Discount engine.
* Order engine.
* Payment engine.
* Inventory engine.

8.5 POS routing
Use configured table/zone/department routing.
Do not invent physical nearest-POS calculations.
Support fallback to another eligible POS when configured.
8.6 Cashier and POS reports
Include:

* POS-wise billing.
* Cashier-wise billing.
* Transactions.
* Discounts.
* Refunds.
* Voids.
* Cash sessions.
* Payment discrepancies.

SECTION 9 — KITCHEN AND KDS
9.1 Kitchen modes
Support:

* Single KDS.
* Multiple section-specific KDS.
* KDS + printer hybrid.
* Printer-only.

Kitchen staff may have limited digital literacy.
Printer-only mode must work without a kitchen app or screen.
9.2 KDS layout
Support:

* Kanban.
* List.
* Cards.
* Status columns.
* Section views.
* Priority.
* Delay indicators.
* Item-level states.
* Touch-friendly interface.
* Full-screen mode.

Use simple labels in Hindi and English.
9.3 Kitchen permissions
Admin configures section/role permissions for:

* Order acceptance.
* Preparation.
* Item-level ready.
* Delay.
* Shortage.
* Cancellation acknowledgement.
* Reprint request.
* Performance.

9.4 Kitchen acceptance
Configurable:

* Automatic.
* Manual.

Set by channel, section and source.
Printer-only defaults to automatic.
Kitchen acceptance is separate from customer-order approval.
9.5 Kitchen tickets
Include:

* Restaurant name/logo.
* Order number.
* Table number.
* Customer name if available.
* Source.
* Order type.
* Items.
* Quantity.
* Variants.
* Add-ons.
* Instructions.
* Order time.
* Priority.
* Delay.
* Waiter.
* Destination.
* Reprint warning.

9.6 Printer-only workflow

1. Ticket prints.
2. Kitchen prepares.
3. Kitchen hands food to waiter/counter.
4. Waiter confirms pickup.
5. Waiter serves or hands over.

Support inferred readiness at pickup time, but do not present it as actual preparation completion.
9.7 Multiple printers
Support:

* Full-order printing.
* Section-wise printing.
* Item-to-printer mapping.
* Master kitchen ticket.
* Fallback printer.
* Common order identity.
* Reprint warnings.

9.8 Print reliability
Use durable local print jobs.
States:

* Pending.
* Sending.
* Accepted by driver/device.
* Failed.
* Retry scheduled.
* Completed according to the supported acknowledgement level.

Do not confuse operating-system spool acceptance with proof that paper physically printed.
Support:

* Printer offline.
* Printer busy.
* Paper out where detectable.
* Cover open where detectable.
* Network interruption.
* USB disconnect.
* Retry.
* Manual reprint.
* Duplicate warning.

If physical print status cannot be confirmed, label it accordingly.
9.9 Kitchen priority and batching
Support:

* FIFO.
* Channel priority.
* Manual urgent/high/normal.
* Delay alerts.
* Item preparation times.
* Combined same-table view.
* Separate original tickets.
* New items highlighted.
* Original timing preserved.
* Partial readiness.

9.10 Cancellation and modification
Support configurable:

* Customer cancellation.
* Staff cancellation.
* Time limits.
* Preparation restrictions.
* Permissions.
* Reason.
* Kitchen notification.
* Refund/adjustment.

Preserve original ticket and modification history.
9.11 Kitchen shortage
Staff can report shortages and delays.
Authorized users can update availability across:

* QR.
* Waiter.
* POS.
* Swiggy.
* Zomato.

Support global, branch and channel overrides.
SECTION 10 — TAKEAWAY AND DELIVERY
Takeaway workflow:
NEW → PREPARING → PACKING → PACKED → HANDED OVER
Support:

* Table delivery.
* Pickup counter.
* Both configurable.

Dine-in customers may add takeaway items.
Create a linked takeaway suborder with:

* Separate kitchen ticket.
* Separate packing state.
* Waiter notification.
* POS visibility.
* Combined or separate billing.

Aggregator orders must show delivery pickup destination and source.
SECTION 11 — BILLING AND PAYMENT
11.1 Billing structures
Support:

* Combined bill.
* Individual bills.
* Single payer for multiple customers.
* Split payment.
* Selective bill.
* Authorized bill transfer.

Preserve customer/order attribution even when another person pays.
11.2 Invoice rules
Finalized invoices are immutable.
Corrections must use controlled adjustment/refund/void events.
Preserve:

* Invoice history.
* Payment history.
* Tax snapshot.
* Price snapshot.
* Discounts.
* Audit.

11.3 Tax and charges
Support:

* GST by item/category.
* Inclusive/exclusive.
* Service charges.
* Packaging charges.
* Delivery charges.
* Item discounts.
* Category discounts.
* Bill discounts.
* Coupons.
* Happy hours.
* Loyalty.
* Channel-specific pricing.
* Approval-based manual discounts.

Do not claim statutory certification without appropriate verification.
11.4 Payment methods
Restaurant-configurable:

* Cash.
* UPI.
* Gateway.
* Supported card terminal.
* Pay at counter.
* Partial.
* Multiple methods.
* Refund.

Dine-in and takeaway can have different payment policies.
11.5 UPI
Support dynamic UPI QR/deep links with amount and unique reference.
Do not assume the QR itself verifies payment.
Automatic verification requires a genuine authorized verification integration.
Screenshots are not proof.
Offline UPI is not guaranteed.
Local cash/payment recording must continue when permitted.
SECTION 12 — INVENTORY AND RECIPE ENGINE
12.1 Inventory tiers

* Basic.
* Recipe-based.
* Complete procurement/inventory.

12.2 Units
Support:

* Purchase units.
* Storage units.
* Recipe units.
* Packaging units.
* Custom units.
* Conversion factors.
* Fractional consumption.
* Wastage.

12.3 Batch management
Support:

* Batch number.
* Purchase date.
* Supplier.
* Purchase cost.
* Manufacturing date.
* Expiry date.
* Quantity.
* FIFO.
* Weighted average.
* FEFO option.
* Expiry alerts.

Costing method and physical consumption method must be separately configurable.
12.4 Recipe management
Support:

* Simple recipes.
* Sub-recipes.
* Nested recipes.
* Reusable gravies/preparations.
* Recipe versions.
* Portion sizes.
* Serving sizes.
* Ingredient substitution.
* Yield.
* Cooking loss.
* Expected consumption.
* Actual consumption.
* Food costing.
* Packaging costing.
* Branch-specific variations.

Historical costs must not change when recipes are updated.
12.5 Reservation and consumption
Support configurable reservation stage.
Display:

* Physical.
* Available.
* Reserved.
* In transit.
* Consumed.

Calculate requirements from recipes, variants, add-ons and quantities.
Use transactional reservation to prevent overselling under simultaneous orders.
12.6 Stage-wise actual consumption

* Ingredients deducted by configured preparation stages.
* Packaging deducted at packing confirmation.
* Expected and actual consumption tracked separately.
* Cancellation, wastage, returns and replacements are separate events.
* Duplicate events must not deduct twice.

12.7 Packaging
Track:

* Containers.
* Lids.
* Spoons.
* Forks.
* Tissues.
* Carry bags.
* Sealing material.
* Custom packaging.

Map packaging by:

* Item.
* Quantity.
* Combo.
* Family pack.
* Order.
* Custom rule.

Separate Dine-in, Takeaway and Delivery packaging.
Record actual packaging changes.
Example: A 250 ml veg container is deducted when the applicable order is actually packed, not when it is first placed.
12.8 Availability
Automatic recipe and packaging-based availability.
Support:

* Minimum safety stock.
* Manual override.
* Branch.
* Channel.
* Approved substitutions.
* Automatic reactivation.
* Alerts.

12.9 Wastage
Track:

* Raw material.
* Prepared food.
* Packaging.
* Expiry.
* Spoilage.
* Over-preparation.
* Damage.
* Spillage.
* Cooking mistakes.
* Quantity.
* Batch.
* Cost.
* Staff.
* Time.
* Optional photo.
* Approval.
* Ledger adjustment.
* Reports.
* Repeated-loss alerts.

12.10 Stocktaking
Support:

* Manual.
* Scheduled.
* Full.
* Category-wise.
* Blind counting.
* Batch-wise.
* Expected/actual.
* Variance.
* Approval.
* Reason.
* Evidence.
* Recount.
* Dispute.
* Audit.

12.11 Procurement
Support:

* Suppliers.
* GST.
* Payment terms.
* Requisitions.
* Approvals.
* Purchase orders.
* Quotations.
* Price comparisons.
* GRN.
* Partial receipts.
* Batch/expiry.
* Quality checks.
* Purchase invoices.
* Debit/credit notes.
* Supplier advances.
* Payments.
* Outstanding.
* Returns.
* Damage/short supply.
* Price history.
* Supplier performance.

A purchase order must not increase stock.
Accepted goods receipt increases stock.
12.12 Replenishment
Support:

* Min/max.
* Safety stock.
* Recipe-based projected consumption.
* Reservations.
* Historical demand.
* Supplier lead time.
* Delivery schedules.
* Day-of-week patterns.
* Seasonality.
* Pending purchase orders.
* MOQ.
* Supplier pricing.
* Branch requirements.
* Consolidated purchase suggestions.

Never create an automatic purchase without authorization.
12.13 Stock transfer
Support:

* Store-to-kitchen.
* Branch-to-branch.
* Requests.
* Approval.
* Dispatch.
* Receiving.
* Partial receipt.
* Shortage.
* Damage.
* In-transit stock.
* Batch/expiry.
* Audit.
* Offline-safe event synchronization.

Pending owner decision: Whether the first release requires multiple independently managed storage locations within each restaurant. Keep the data model capable of supporting them without forcing an unapproved workflow.
SECTION 13 — SWIGGY AND ZOMATO
Support both integrations subject to actual approved access.
Unified order dashboard with channel filters.
Support:

* Order ingestion.
* Kitchen routing.
* Status synchronization where supported.
* Menu availability where supported.
* Cancellation.
* Channel reports.
* Sales.
* Discounts.
* Commissions.
* Settlements where available.

Global, channel and branch menu availability overrides.
Do not invent or guarantee unsupported APIs.
SECTION 14 — WHATSAPP BRIDGE
Support two methods where technically and legally permitted:

1. QR/session-based WhatsApp Web-style bridge.
2. Phone number + OTP/Business API connection.

Support:

* Same number primary/fallback.
* Different numbers primary/fallback.
* Health checks.
* Priority.
* Failover.
* Delivery status.
* Retry.
* Deduplication.
* Sent number identity.

Messages:

* Order confirmation.
* Order ready.
* Bill.
* Payment receipt.
* Dine-in offers.
* Birthday/anniversary.
* Feedback.
* Inactive customer offer.

Offer engine:

* Time-based.
* Order-based.
* Behaviour-based.
* Spend-based.
* Category-based.
* First-time customer.
* Custom rules.

Respect consent and platform policy.
Do not guarantee that both connection methods are free.
SECTION 15 — CRM AND LOYALTY
CRM retention is configurable:

* Session-only.
* Long-term.

Long-term CRM may include:

* Customer profile.
* Order history.
* Visits.
* Frequency.
* Spend.
* Preferences.
* Feedback.

Order mobile number is not automatic marketing consent.
Loyalty:

* Points.
* Cashback.
* Wallet.
* Membership tiers.
* Referrals.
* Birthday/anniversary.
* Redemption.
* Expiry.
* Analytics.

Separate points, cashback and wallet ledgers.
Reverse applicable rewards on refund/cancellation.
SECTION 16 — SAAS ADMINISTRATION AND SUBSCRIPTIONS
16.1 Multi-tenant administration
Separate tenant, branch, user and device boundaries.
16.2 Subscription
Super Admin can:

* Create unlimited plans.
* Edit plans.
* Enable/disable individual entitlements.
* Add paid modules.
* Override individual restaurants.
* Custom pricing.
* Discounts.
* Trials.
* Expiry.
* Grace periods.
* Renewal.
* Branch limits.
* POS/device limits.
* Usage.
* Subscription revenue.

Backend must enforce entitlements.
16.3 Multi-branch
Default one outlet.
Additional branches are paid add-ons.
Owner central management with branch overrides.
16.4 White-label
Support paid:

* Branding.
* Colors.
* QR.
* Invoices.
* Kitchen tickets.
* Notifications.
* Custom domain.
* Branded ordering page.
* Desktop identity where feasible.
* SaaS branding removal.

16.5 Dedicated deployment
Shared SaaS is default.
Dedicated database/server deployment is a paid premium option.
SECTION 17 — CASH, EXPENSES, STAFF AND ACCOUNTING
17.1 Cash

* Opening balance.
* Cash-in/out.
* Expenses.
* Denomination.
* Cashier sessions.
* Handover.
* Expected closing.
* Actual closing.
* Shortage/excess.
* Manager exceptions.
* Audit.

17.2 Expenses

* Categories.
* Recurring.
* Rent.
* Salaries.
* Electricity.
* Raw material.
* Maintenance.
* Marketing.
* Commission.
* Cash/UPI/bank.
* Receipt.
* Approval.
* Budget vs actual.
* Branch reporting.

17.3 Staff

* Employee profile.
* Roles.
* Departments.
* Shifts.
* Breaks.
* Overtime.
* Leave.
* Salary.
* Advances.
* Deductions.
* Incentives.
* Commission.
* Performance.

17.4 Attendance
Geofence QR attendance.
Support:

* GPS + QR.
* GPS + QR + Wi-Fi/LAN.
* Radius.
* Rotating QR.
* Check-in/out.
* Late/early.
* Missed attendance.
* Admin correction with audit.

Do not claim perfect GPS spoofing prevention.
17.5 Payroll

* Fixed monthly.
* Hourly.
* Daily.
* Attendance deductions.
* OT.
* Advances.
* Deductions.
* Incentives.
* Commission.
* Bonus.
* Salary slips.

17.6 Accounting

* Income.
* Expenses.
* Cash/bank.
* Payables.
* Receivables.
* P&L.
* Financial reports.
* Tax reports.
* Tally.
* Excel.
* External integrations.

Distinguish operational accounting from statutory accounting.
SECTION 18 — RESERVATIONS, FEEDBACK AND NOTIFICATIONS
18.1 Reservations

* Date/time.
* Guests.
* Customer.
* Table.
* Confirmation.
* Modification.
* Cancellation.
* Deposit.
* No-show.
* Online booking.
* Website.
* Walk-in queue.
* QR waitlist.
* WhatsApp reminder.

Reservation does not equal occupancy.
18.2 Feedback

* QR ratings.
* Food.
* Service.
* Cleanliness.
* Ambience.
* Complaints.
* Manager alerts.
* WhatsApp feedback.
* Negative escalation.
* Resolution.
* Staff ratings.
* Analytics.

18.3 Notifications

* In-app.
* Sound.
* Visual.
* Role routing.
* Device routing.
* Acknowledgement.
* Escalation.
* Offline queue.
* Retry.
* History.
* Status.
* Priority.

SECTION 19 — OWNER DASHBOARD AND REPORTING
19.1 Dashboard
Fully customizable:

* Add widgets.
* Remove widgets.
* Rearrange.
* Custom date ranges.
* Saved layouts.
* Real-time monitoring.

19.2 Metrics

* Sales.
* Revenue.
* Collections.
* Refunds.
* Profit/loss.
* Orders.
* Tables.
* Item/category performance.
* POS.
* Waiter.
* Kitchen.
* Customer acquisition.
* Repeat visits.
* Aggregator channels.
* WhatsApp.
* Loyalty.
* Offers.
* Expenses.
* Inventory.
* Wastage.

Clearly distinguish revenue, collection, refunds, estimated profit and actual profit.
19.3 Reports

* PDF.
* Excel.
* CSV.
* Filters.
* Report builder.
* Scheduled reports.
* Email/WhatsApp.
* Role-wise.
* Branch-wise.
* Saved templates.
* Export audit.

SECTION 20 — HARDWARE AND DEVICE MANAGEMENT
Support compatible:

* Thermal printers.
* USB.
* LAN.
* Supported Bluetooth.
* Barcode scanners.
* Cash drawers.
* Customer displays.
* Supported payment terminals.

Provide:

* Discovery.
* Routing.
* Drivers.
* Diagnostics.
* Health.
* Reconnection.
* Test print.
* Queue.
* Retry.
* Error history.

Do not claim universal compatibility.
SECTION 21 — CLOUD INFRASTRUCTURE, BACKUP AND UPDATES
21.1 Cloud architecture
Start cost-efficiently.
Support:

* Separate application.
* Database.
* Object storage.
* Load balancing.
* Horizontal scaling.
* Replication.
* Independent backup.
* Monitoring.
* Disaster recovery.
* Multi-region recovery later.

21.2 Backups

* Encrypted cloud backups.
* Local backups.
* Frequency.
* Versions.
* Point-in-time recovery where supported.
* Disaster recovery.
* Restore tests.
* Sync recovery.

Primary and backup storage must not depend on the same physical failure domain.
21.3 Updates

* Critical security updates.
* Scheduled normal updates.
* Staged rollout.
* Compatibility.
* Retry.
* Rollback.
* Update history.

Never force an offline POS update during active restaurant operations.
SECTION 22 — SUPPORT AND MONITORING
22.1 Support

* WhatsApp.
* Phone.
* Tickets.
* Attachments.
* Priority.
* Device health.
* Remote diagnostics.
* Permission-based support.
* SLA.
* Escalation.
* Audit.

Remote access OFF by default.
22.2 Monitoring
Monitor:

* Cloud.
* Internet.
* POS.
* Waiter.
* Kitchen.
* KDS.
* Printers.
* Coordinator.
* Sync.
* Database.
* Storage.
* Device health.

Provide safe recovery and alerts.
No AI features.
SECTION 23 — RBAC, LANGUAGES AND DATA OWNERSHIP
23.1 RBAC
Unlimited configurable roles.
Permissions by:

* Module.
* Action.
* Branch.
* Device.
* Approval amount.
* Temporary access.

Enforce in backend.
23.2 Languages
Initially:

* Hindi.
* English.

Extensible localization.
Per-user/device configuration.
23.3 Data ownership
Restaurant owns operational data.
Support:

* Complete export.
* Structured export.
* API export.
* Account closure.
* Retention.
* Lawful deletion.
* Backup expiry.
* Audit.

SECTION 24 — ONBOARDING
Hybrid self-service and assisted onboarding.
Include:

* Restaurant profile.
* Branch.
* Tables.
* QR.
* Menu import.
* CSV.
* Staff.
* POS.
* Waiter devices.
* Kitchen.
* Printers.
* Integrations.
* Configuration checklist.
* Test order.
* Test bill.
* Test print.
* Offline readiness test.

SECTION 25 — DATABASE DESIGN REQUIREMENTS
Prepare normalized schemas and ERD for these domains.
SaaS and identity
tenants, subscriptions, plans, entitlements, add_ons, feature_overrides, branches, users, roles, permissions, role_permissions, user_branch_access, devices, device_credentials, device_health, coordinator_leases.
QR and customer sessions
qr_codes, qr_assignments, qr_sessions, table_sessions, session_customers, session_memberships, session_permissions, customer_preferences.
Tables
restaurant_tables, table_zones, table_state_events, table_assignments, table_transfers, reservations.
Menu
menu_categories, menu_items, variants, addons, combos, images, prices, availability, channel_overrides, menu_versions.
Orders
orders, order_items, modifiers, instructions, events, sources, suborders, status_history, cancellations, modifications.
Waiters
waiter_profiles, availability, assignments, capacity, tasks, task_events, handovers, performance.
POS and billing
pos_devices, cashier_sessions, bills, invoices, invoice_items, adjustments, discounts, tax_lines, service_charges, packaging_charges, payment_allocations.
Payments
payments, attempts, events, methods, refunds, reconciliation.
Kitchen
sections, devices, printers, routes, tickets, ticket_items, status_events, acceptance_events, priority_events, shortage_reports.
Inventory
items, categories, units, conversions, locations, batches, balances, reservations, movements, adjustments, transfers, transfer_items, stock_counts, stock_count_items, wastage_records.
Recipes
recipes, versions, ingredients, subrecipes, yields, substitutions, packaging_rules, actual_consumption.
Procurement
suppliers, supplier_products, requisitions, purchase_orders, purchase_order_items, GRNs, receipt_items, purchase_invoices, returns, supplier_payments, supplier_ledger.
Finance
cash_sessions, cash_movements, denominations, expenses, categories, approvals, financial_entries.
Staff
employee_profiles, shifts, attendance, corrections, leaves, salary_structures, payroll_runs, salary_slips, advances, incentives.
Customer and marketing
customers, visits, preferences, consents, loyalty_accounts, loyalty_transactions, wallet_transactions, tiers, referrals, campaigns, campaign_events.
Integrations
connections, credentials, integration_events, aggregator_orders, aggregator_status_history, WhatsApp_connections, messages, webhooks, deliveries, API_keys.
Operations
notifications, deliveries, support_tickets, audit_logs, backups, sync_events, checkpoints, outbox, inbox, dead_letter_events, update_history.
This is a logical domain inventory, not a requirement to create duplicate or unnecessary tables.
SECTION 26 — REQUIRED STATE MACHINES
Document valid states, transitions, permissions, offline behavior, idempotency, audit and recovery for:

1. QR session.
2. Table session.
3. Table lifecycle.
4. Order lifecycle.
5. Order item lifecycle.
6. Kitchen ticket.
7. Kitchen item.
8. Takeaway packaging.
9. Waiter task.
10. Waiter assignment.
11. Waiter handover.
12. Bill.
13. Invoice.
14. Payment.
15. Refund.
16. Cashier session.
17. Inventory reservation.
18. Inventory movement.
19. Purchase order.
20. GRN.
21. Stock transfer.
22. Stock count.
23. Attendance.
24. Subscription.
25. Coordinator.
26. Cloud synchronization.
27. Printer job.
28. Notification delivery.

SECTION 27 — FAILURE SCENARIO MATRIX
The following tests are mandatory.
27.1 Server and network

* Internet disconnected.
* Cloud API unavailable.
* Authentication unavailable.
* Cloud database unavailable.
* DNS failure.
* Router restart.
* Wi-Fi unavailable.
* LAN available but internet unavailable.
* Internet restored.
* Cloud restored after prolonged outage.
* Network partition.
* Duplicate event delivery.
* Delayed event delivery.

27.2 Coordinator

* Primary POS shutdown.
* Primary crash.
* Primary service failure.
* Secondary takeover.
* Secondary failure.
* Tertiary takeover.
* Election interrupted.
* Simultaneous election.
* Old coordinator returns.
* Split-brain attempt.
* Stale lease.
* Fencing rejection.

27.3 Storage

* Database locked.
* Disk full.
* Corruption.
* Power failure.
* Application crash during transaction.
* Outbox recovery.
* Migration failure.
* Backup restore.

27.4 QR and orders

* Many customers scan simultaneously.
* Same customer scans repeatedly.
* Multiple customers join.
* Customer refuses identity details.
* Customer joins expired session.
* QR reassigned while old session exists.
* QR disabled while session active.
* QR ordering offline.
* QR order during coordinator election.
* QR order submission acknowledgement lost.
* Waiter manual order simultaneously with QR order.
* POS manual order simultaneously with QR order.

27.5 Waiter

* Waiter offline.
* Waiter device lost.
* Waiter transfer during active task.
* Waiter reassigned.
* Waiter capacity reached.
* Admin override.
* Waiter payment recorded before disconnect.
* Duplicate task acknowledgement.

27.6 Kitchen and printers

* Kitchen device offline.
* Printer offline.
* Printer busy.
* Paper out.
* USB disconnect.
* Network disconnect.
* Print acknowledgement lost.
* Duplicate print retry.
* Kitchen partial readiness.
* Cancellation during preparation.
* Modification after ticket printing.
* Kitchen acceptance timeout.

27.7 Payments and billing

* Duplicate payment submission.
* Payment pending.
* Payment verification unavailable.
* Partial payment.
* One payer for multiple customers.
* Multiple payment methods.
* Refund.
* Invoice finalization during outage.
* Duplicate invoice attempt.
* Cashier shift closure during outage.
* Cloud recovery after local settlement.

27.8 Inventory

* Concurrent stock reservations.
* Recipe calculation.
* Sub-recipe consumption.
* Packaging at packing.
* Partial packing.
* Cancellation.
* Wastage.
* Replacement.
* Expired batch.
* FIFO.
* Weighted average.
* FEFO.
* Physical stocktaking.
* GRN partial delivery.
* Purchase return.
* Stock transfer.
* In-transit stock.
* Duplicate movement.
* Offline inventory changes.

27.9 Security

* Cross-tenant access.
* Unauthorized branch access.
* Role escalation.
* Device revocation.
* Expired QR token.
* Replay.
* Invalid session.
* Rate limiting.
* Backup access.
* Audit integrity.

SECTION 28 — REQUIREMENT TRACEABILITY
Create a master traceability matrix.
Every requirement must have:

* Requirement ID.
* Original requirement.
* Module.
* Screen.
* API.
* Database entity.
* Permission.
* State machine.
* Offline behavior.
* Failure behavior.
* Test case.
* Implementation status.
* Evidence of completion.

Use these implementation statuses:

* Not Started.
* Designed.
* In Development.
* Implemented.
* Tested.
* Verified.
* Blocked.
* Deferred by Owner.

Do not mark a feature as complete based only on frontend appearance.
SECTION 29 — IMPLEMENTATION ROADMAP
Phase 1 — Foundation

* Repository audit.
* Architecture.
* Database.
* Tenant isolation.
* Authentication.
* Device identity.
* RBAC.
* Audit logs.

Phase 2 — Offline engine

* Native POS.
* Local service.
* SQLite.
* Coordinator election.
* LAN discovery.
* Local APIs.
* Outbox/inbox.
* Synchronization.
* Recovery.
* Monitoring.

This phase must pass real outage tests before moving to full operational rollout.
Phase 3 — Core restaurant operations

* Menu.
* Tables.
* QR.
* Sessions.
* Orders.
* POS.
* Waiter.
* Billing.
* Payments.

Phase 4 — Kitchen

* KDS.
* Kitchen sections.
* Printer routing.
* Printer-only.
* Kitchen statuses.
* Partial readiness.
* Takeaway.

Phase 5 — Inventory

* Units.
* Batches.
* Recipes.
* Reservations.
* Consumption.
* Packaging.
* Wastage.
* Stocktaking.
* Procurement.
* Transfers.

Phase 6 — Customer and business management

* CRM.
* Loyalty.
* WhatsApp.
* Aggregators.
* Feedback.
* Reservations.

Phase 7 — Financial and workforce modules

* Cash.
* Expenses.
* Attendance.
* Payroll.
* Accounting.

Phase 8 — SaaS administration

* Subscriptions.
* Entitlements.
* Multi-branch.
* White-label.
* Dedicated deployment.

Phase 9 — Production readiness

* Security.
* Backups.
* Disaster recovery.
* Monitoring.
* Performance.
* Hardware compatibility.
* Support.
* Documentation.

SECTION 30 — ACCEPTANCE CRITERIA
The system cannot be declared production-ready until it demonstrates:

1. Restaurant works without a dedicated server machine.
2. Multiple POS devices communicate over LAN.
3. Primary coordinator can fail.
4. Secondary coordinator can take over under defined election rules.
5. Stale coordinator cannot overwrite current authority.
6. QR works locally during internet/cloud outages when prerequisites exist.
7. Waiter manual orders work locally.
8. POS manual billing works locally.
9. Kitchen receives orders locally.
10. Printer-only kitchen works.
11. Printer failure does not lose orders.
12. Duplicate events do not duplicate transactions.
13. Cloud synchronization recovers correctly.
14. Customer sessions survive supported device/network interruptions.
15. Order attribution is preserved.
16. Flexible billing works.
17. Payments remain auditable.
18. Finalized invoices remain immutable.
19. Inventory and recipes calculate correctly.
20. Packaging deducts at packing confirmation.
21. Stock reservations are concurrency-safe.
22. Batch costing works.
23. Procurement does not increase stock before receipt.
24. Stock transfer records in-transit state.
25. Tenant isolation is enforced.
26. Permissions are enforced by backend.
27. Backup restoration is tested.
28. Device health is visible.
29. Server-down recovery is documented and tested.
30. All important operational workflows have traceable test evidence.

SECTION 31 — PREVIOUSLY APPROVED PRODUCT DECISIONS
The following are approved and must not be silently changed.
QR and customer

* Unlimited QR generation.
* Manual table assignment.
* Activation/deactivation/archive.
* Dine-in/Takeaway/Both.
* Both defaults to Dine-in.
* Branded QR experience.
* Configurable name/mobile requirements.
* Shared + individual customer session.
* Configurable session joining.
* No mandatory waiter approval for ordinary QR orders.
* Multiple customers may order at one table.
* One person may pay for everyone.
* Unrelated customers may have separate bills.
* Customer visibility configurable.
* Customer call waiter.
* Water preference prompt.
* Customer order tracking.
* Configurable cancellation/modification.
* Offline QR ordering.
* Secure session tokens.

Waiter

* Four allocation modes.
* Hard capacity with Admin Override.
* Assigned-only or all-active table visibility.
* Manual POS/Admin assignment.
* Manual order-taking.
* Optional customer name/mobile for manual orders.
* Configurable permissions.
* Configurable service tasks.
* Handover.
* Payment collection.
* Offline waiter panel.
* Performance and incentives.

POS

* Unlimited POS terminals within entitlements.
* Manual billing through POS.
* Manual billing through waiter.
* Unique POS identity.
* POS-wise reports.
* Configured zone/table routing.
* Common order engine.
* Aggregator channel visibility.

Kitchen

* Single/multiple/hybrid KDS.
* Printer-only kitchen.
* Low-literacy workflow.
* Kitchen acceptance configurable.
* Printer routing.
* Master ticket.
* Partial readiness.
* Kitchen batching.
* Priority.
* Cancellation/modification.
* Shortage reporting.
* Packaging inventory.
* Packing confirmation deduction.

Billing and payment

* Combined/individual bills.
* Single payer.
* Split payment.
* Selective billing.
* Immutable finalized invoices.
* Configurable tax and charges.
* Cash, UPI and gateway options.
* UPI QR without gateway, without assuming automatic verification.

Inventory

* Basic/recipe/complete modules.
* Stage-wise consumption.
* Custom units and conversions.
* Batch management.
* FIFO/weighted-average.
* FEFO option.
* Recipe-based reservation.
* Sub-recipes.
* Recipe versions.
* Yield and cooking loss.
* Packaging mapping.
* Menu availability from stock.
* Wastage.
* Stocktaking.
* Procurement.
* Replenishment.
* Transfers.

Business and SaaS

* Swiggy/Zomato integration subject to approved access.
* Dual WhatsApp connection approach.
* Loyalty.
* CRM.
* Paid multi-branch.
* Custom subscriptions and entitlements.
* Owner dashboard.
* Cash management.
* Expenses.
* HR and payroll.
* Accounting.
* Feedback.
* Reservations.
* Notifications.
* Backup and disaster recovery.
* Monitoring.
* RBAC.
* English/Hindi.
* Reporting/export.
* Restaurant data ownership.
* APIs/webhooks.
* Paid white-label.
* Hardware abstraction.
* Hybrid onboarding.
* Modular monolith.
* No AI features.

SECTION 32 — UNRESOLVED DECISIONS
Do not silently assume answers.
The following decisions need confirmation before their respective workflows are finalized:

1. Whether multiple independent storage locations within each restaurant are required in the initial release.
2. Exact local QR URL/discovery deployment method after validating mobile-browser and router compatibility.
3. Exact automatic UPI verification provider/mechanism, if automatic verification is required.
4. Exact aggregator integration access and approved provider.
5. Exact WhatsApp connection providers and their commercial/policy limitations.
6. Exact hardware models to certify in the compatibility matrix.
7. Exact invoice numbering and statutory configuration after professional validation.
8. Exact coordinator quorum/witness design after deployment and network threat analysis.

Keep the architecture extensible while these decisions remain open.
SECTION 33 — FIRST INSTRUCTION TO CLAUDE CODE
Do not start by generating the entire software.
First perform a complete repository audit and produce:
A. Repository report

* Existing stack.
* Existing architecture.
* Working features.
* Broken features.
* Database.
* APIs.
* Integrations.
* Deployment.
* Technical debt.

B. Architecture report

* Cloud architecture.
* Local coordinator.
* Startup.
* Recovery.
* LAN.
* Device election.
* Split-brain controls.
* Synchronization.
* Security.
* Backup.

C. Database report

* ERD.
* Tables.
* Relations.
* Indexes.
* Constraints.
* Transactions.
* Migration strategy.

D. Requirement matrix
Map every requirement in this document to:

* Frontend.
* Backend.
* Database.
* Permission.
* Offline workflow.
* Failure workflow.
* Test.

E. Risk register
List:

* Technical risks.
* Hardware risks.
* Platform/API restrictions.
* Data consistency risks.
* Offline limitations.
* Security risks.
* Recovery risks.

F. Implementation roadmap
Define:

* Dependency order.
* Milestones.
* Agent responsibilities.
* Testing gates.
* Rollback strategy.
* Production acceptance.

Only after owner review should full implementation begin.
FINAL PRODUCT PRINCIPLE
Build a restaurant management SaaS where:

* QR ordering is reliable.
* POS and waiter operations are simple.
* Kitchen staff can work with or without screens.
* Printing failures do not lose orders.
* Inventory reflects actual operations.
* Billing remains financially auditable.
* Devices can recover from failures.
* The restaurant can continue essential operations during cloud outages.
* Data synchronizes safely after recovery.
* Restaurant owners have control.
* SaaS administrators can manage subscriptions and deployments.
* The architecture can scale without unnecessary complexity.

Reliability, transaction integrity, recoverability and operational simplicity take priority over decorative features or premature complexity.
The final software must be demonstrated through real operational and failure tests, not just screenshots or feature checklists.
