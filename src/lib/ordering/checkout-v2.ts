import type { PaymentChannel } from "@/types/ordering";

/**
 * Checkout of Servana Order v2 (ORD2-12 part d, ORD2-14). Pure rules the v2 screens share; the screens only draw them.
 */

/**
 * The grouped payment picker is off until the owner approves the payment gateway (ORD2-14). Off, a v2 checkout
 * lists the same channels as classic. It is a build-time flag, so turning it on changes what is drawn and
 * nothing about how an order is placed or paid.
 */
export function paymentPickerV2On(): boolean {
  return process.env.NEXT_PUBLIC_ORDER_PAYMENT_PICKER_V2 === "on";
}

export type MethodKind = "tap" | "qris" | "va" | "wallet" | "card";

/** One group of the picker: the channels the merchant has on, or none, which draws the group switched off. */
export interface MethodGroup {
  kind: MethodKind;
  channels: PaymentChannel[];
}

const KIND_OF: Record<PaymentChannel, MethodKind> = {
  QRIS: "qris",
  VIRTUAL_ACCOUNT: "va",
  GOPAY: "wallet",
  SHOPEEPAY: "wallet",
  DANA: "wallet",
  OVO: "wallet",
};

/**
 * Cashier, QRIS, virtual account, wallets, card (PM, 5 Nov 2026). `active` are the channels the guest may use for this total,
 * in Studio's order. Tap-to-pay is the cashier's card machine and a card needs the gateway's card payment: neither is a channel
 * yet, so both are always switched off here. A wallet group appears only when the merchant has one on.
 */
export function methodGroups(active: readonly PaymentChannel[]): MethodGroup[] {
  const of = (kind: MethodKind) => active.filter((channel) => KIND_OF[channel] === kind);
  const groups: MethodGroup[] = [
    { kind: "tap", channels: [] },
    { kind: "qris", channels: of("qris") },
    { kind: "va", channels: of("va") },
    { kind: "wallet", channels: of("wallet") },
    { kind: "card", channels: [] },
  ];
  return groups.filter((group) => group.kind !== "wallet" || group.channels.length > 0);
}

/**
 * What the order error offers the guest, by the server's code: change the cart, send the same order again (it keeps
 * its idempotency key, so it is not ordered twice), leave for the menu where nothing here can fix it, or nothing when the
 * message already points at the field to fix.
 */
export type OrderErrorAction = "cart" | "retry" | "menu" | "none";

const CART_CODES = new Set(["unavailable", "invalid_choice", "below_minimum", "qty_limit"]);
const RETRY_CODES = new Set(["network", "other", "server_error", "rate_limited", "payment_unavailable", "payment_in_progress", "payment_page"]);
const MENU_CODES = new Set([
  "closed", "paused", "view_only", "channel_unavailable", "table_unavailable", "store_unavailable", "store_changed", "table_changed",
  "mode_changed", "mode_unavailable", "online_payment_unavailable", "no_payment", "form_unavailable",
]);

export function orderErrorAction(code: string): OrderErrorAction {
  if (CART_CODES.has(code)) return "cart";
  if (RETRY_CODES.has(code)) return "retry";
  return MENU_CODES.has(code) ? "menu" : "none";
}
