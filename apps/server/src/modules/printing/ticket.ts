/**
 * The printable documents and the code that turns them into lines live in the shared package, so the bill designer in
 * Admin can show a live preview with exactly the same code the printer uses. This file only passes them on.
 */
export {
  buildLines, formatMoney, courseName,
  type TicketLine, type PrintDoc, type ShopInfo,
} from '@restrobill/shared';
