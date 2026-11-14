import { dishQuantity } from "./cart";
import { GUEST_MAX_QTY } from "./guest-order";
import type { CartLine } from "@/types/ordering";

/** From this many of one dish in one message, Kak Servi asks the guest to check it on the dish card; it never adds that many on its own (#1408). */
export const CHAT_CONFIRM_QTY = 10;

/** The most of one dish the cart takes: the store's maximum, never above the order's own. */
export const chatQtyLimit = (storeMax: number | undefined) => Math.min(storeMax ?? GUEST_MAX_QTY, GUEST_MAX_QTY);

/**
 * What the chat does with "add `qty`" or "make it `qty`": the cart takes it (`apply`), refuses it because the dish would pass
 * the limit and says so (`over`), or leaves the number for the guest to confirm on the card (`confirm`). `setLineId` is the line
 * "make it" replaces, so its own quantity does not count twice.
 */
export function planChatQuantity(lines: CartLine[], dishId: string, qty: number, storeMax: number | undefined, setLineId?: string): "apply" | "over" | "confirm" {
  const limit = chatQtyLimit(storeMax);
  if (dishQuantity(lines, dishId, setLineId) + qty > limit) return "over";
  return qty >= CHAT_CONFIRM_QTY ? "confirm" : "apply";
}
