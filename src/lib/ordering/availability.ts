import type { OrderingAvailability } from "@/types/ordering";

/** Why guests cannot order right now, or null when they can. The e-menu wins over opening hours. */
export type OrderingBlock = "view_only" | "paused" | "closed_day" | "outside_hours";

export function orderingBlock(state: OrderingAvailability): OrderingBlock | null {
  if (state.mode === "view_only") return "view_only";
  if (state.open) return null;
  return state.reason ?? "outside_hours";
}

/** The merchant's note for guests, only when the notice shown is the pause or the closed day it belongs to. */
export function orderingMessage(state: OrderingAvailability): string | null {
  const block = orderingBlock(state);
  return (block === "paused" || block === "closed_day") && state.message ? state.message : null;
}
