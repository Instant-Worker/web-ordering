import type { OrderingAvailability } from "@/types/ordering";

/**
 * Why guests cannot order right now, or null when they can. The e-menu wins over opening hours, and a
 * store with no way to take payment ("no_payment", review 5566073407 of #201) over a pause or closing time.
 */
export type OrderingBlock = "view_only" | "no_payment" | "paused" | "closed_day" | "outside_hours";

export function orderingBlock(state: OrderingAvailability): OrderingBlock | null {
  if (state.mode === "view_only") return "view_only";
  if (state.reason === "no_payment") return "no_payment";
  if (state.open) return null;
  return state.reason ?? "outside_hours";
}

/** The merchant's note for guests, only when the notice shown is the pause or the closed day it belongs to. */
export function orderingMessage(state: OrderingAvailability): string | null {
  const block = orderingBlock(state);
  return (block === "paused" || block === "closed_day") && state.message ? state.message : null;
}
