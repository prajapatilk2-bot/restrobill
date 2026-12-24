/**
 * Domain events – the ONLY cross-module communication channel.
 * Server emits these via the EventBus; modules subscribe, never call each other directly.
 */

import type { UUID } from '../types';

// ─── Event names (string union) ───────────────────────────────────────────────

export type DomainEventName =
  | 'order.placed'
  | 'order.item_added'
  | 'order.item_cancelled'
  | 'order.completed'
  | 'order.cancelled'
  | 'kot.created'
  | 'kot.ready'
  | 'print_job.queued'
  | 'print_job.done'
  | 'print_job.failed'
  | 'bill.created'
  | 'bill.finalized'
  | 'bill.voided'
  | 'bill.refunded'
  | 'payment.created'
  | 'payment.confirmed'
  | 'table.status_changed'
  | 'menu.item_updated'
  | 'whatsapp.send_requested'
  | 'whatsapp.sent'
  | 'whatsapp.failed'
  // Inventory
  | 'inventory.item.created'
  | 'purchase.received'
  | 'stock.low'
  | 'stock.deducted'
  | 'stock.wasted'
  | 'stock.adjusted'
  // Aggregator channels
  | 'aggregator.order_received'
  | 'aggregator.order_accepted';

// ─── Typed payloads ───────────────────────────────────────────────────────────

export interface OrderPlacedPayload {
  orderId: UUID;
  tableId: UUID | null;
  orderType: 'dine_in' | 'takeaway';
  waiterUserId: UUID;
}

export interface OrderItemAddedPayload {
  orderId: UUID;
  orderItemIds: UUID[];
}

export interface OrderItemCancelledPayload {
  orderId: UUID;
  orderItemIds: UUID[];
  /** why it was taken off: printed on the CANCEL KOT and shown on the kitchen screen */
  reason?: string;
}

export interface KotCreatedPayload {
  kotId: UUID;
  orderId: UUID;
  isCancel: boolean;
  printJobId: UUID;
}

export interface PrintJobQueuedPayload {
  printJobId: UUID;
  type: 'kot' | 'bill' | 'test';
  referenceId: UUID;
}

export interface BillFinalizedPayload {
  billId: UUID;
  orderId: UUID | null;
  tableId: UUID | null;
  grandTotal: number;
}

export interface BillRefundedPayload {
  billId: UUID;
  orderId: UUID | null;
  amount: number;
}

export interface PaymentConfirmedPayload {
  paymentId: UUID;
  billId: UUID;
  method: string;
  amount: number;
  confirmedBy: UUID;
}

export interface TableStatusChangedPayload {
  tableId: UUID;
  oldStatus: string;
  newStatus: string;
  currentOrderId: UUID | null;
}

export interface WhatsappSendRequestedPayload {
  queueItemId: UUID;
  billId: UUID;
  mobile: string;
  type: 'bill' | 'receipt';
}

// ─── Generic envelope ────────────────────────────────────────────────────────

export interface DomainEvent<T = unknown> {
  name: DomainEventName;
  deviceId: string;
  occurredAt: string; // ISO-8601 UTC
  payload: T;
}
