import type { PaymentChannel } from "@/types/ordering";

/**
 * Checkout of Servana Order v2 (ORD2-12 part d, ORD2-14). Pure rules the v2 screens share; the screens only draw them.
 */

export type MethodKind = "cashac" | "qris" | "va" | "wallet" | "card";

const KIND_OF: Record<PaymentChannel, MethodKind> = {
  QRIS: "qris",
  VIRTUAL_ACCOUNT: "va",
  GOPAY: "wallet",
  SHOPEEPAY: "wallet",
  DANA: "wallet",
  OVO: "wallet",
  CARD: "card",
  CASHAC: "cashac",
};

/** One card of the picker. */
export interface MethodRow {
  channel: PaymentChannel;
  kind: MethodKind;
}

/**
 * The cards a guest picks from (PAY-10c, R-PCG-01): the channels the guest may use for this total, in the order
 * Studio set, and nothing else. No group names and no switched-off cards: a way to pay the store does not offer is not drawn.
 */
export function methodRows(active: readonly PaymentChannel[]): MethodRow[] {
  return active.map((channel) => ({ channel, kind: KIND_OF[channel] }));
}

/**
 * The channels in the order the guest sees them: "Bayar sekarang" first, "Nanti di kasir" after, each keeping the order
 * Studio set. The first one is the choice the page starts with, so what is ticked is always the card on top (#1506).
 */
export function shownChannels(active: readonly PaymentChannel[]): PaymentChannel[] {
  return [...methodRows(active)].sort((a, b) => Number(a.kind === "cashac") - Number(b.kind === "cashac")).map((row) => row.channel);
}

const channelKey = (slug: string) => `servana:pay-channel:${slug}`;

/** The online channel this guest paid with last time at this brand, or undefined (nothing saved, storage blocked). Never CASHAC. */
export function readRememberedChannel(slug: string): PaymentChannel | undefined {
  try {
    const code = window.localStorage.getItem(channelKey(slug));
    return code && code !== "CASHAC" && Object.hasOwn(KIND_OF, code) ? (code as PaymentChannel) : undefined;
  } catch {
    return undefined;
  }
}

/** Saves only the channel code; "Nanti di kasir" is not remembered, so it never becomes the default. */
export function rememberChannel(slug: string, channel: PaymentChannel): void {
  if (channel === "CASHAC") return;
  try {
    window.localStorage.setItem(channelKey(slug), channel);
  } catch {
    /* storage blocked: the page still works, it just does not remember */
  }
}

/** The channel ticked at first: the remembered one when it is still shown, otherwise the card on top. */
export function startingChannel(shown: readonly PaymentChannel[], remembered: PaymentChannel | undefined): PaymentChannel | undefined {
  return remembered && shown.includes(remembered) ? remembered : shown[0];
}

/**
 * What the order error offers the guest, by the server's code: change the cart, send the same order again (it keeps
 * its idempotency key, so it is not ordered twice), leave for the menu where nothing here can fix it, or nothing when the
 * message already points at the field to fix.
 */
export type OrderErrorAction = "cart" | "retry" | "menu" | "none";

/** Gateway refusals the server explains in the guest's words (the amount, the phone number, the gateway); the message names the fix. */
export const PAYMENT_FAILURE_CODES = ["payment_below_minimum", "payment_above_maximum", "payment_phone_invalid", "payment_refused"];
const CART_CODES = new Set(["unavailable", "invalid_choice", "below_minimum", "qty_limit", "payment_below_minimum", "payment_above_maximum"]);
const RETRY_CODES = new Set(["network", "other", "server_error", "rate_limited", "payment_unavailable", "payment_timeout", "payment_in_progress", "payment_page"]);
const MENU_CODES = new Set([
  "closed", "paused", "view_only", "channel_unavailable", "table_unavailable", "store_unavailable", "store_changed", "table_changed",
  "mode_changed", "mode_unavailable", "online_payment_unavailable", "no_payment", "form_unavailable",
]);

export function orderErrorAction(code: string): OrderErrorAction {
  if (CART_CODES.has(code)) return "cart";
  if (RETRY_CODES.has(code)) return "retry";
  return MENU_CODES.has(code) ? "menu" : "none";
}
