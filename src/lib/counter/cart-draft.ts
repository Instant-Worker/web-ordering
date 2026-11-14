import type { Channel } from "./types";
import type { CartLine } from "./cart";

/*
 * The cashier's cart survives a reload of the page (#1395). It is kept in sessionStorage: gone when the tab or the
 * app closes, never shared between devices. Only what rebuilds the basket is kept: no customer name or number and
 * no discount (a discount may hold a manager's approval, so it is asked for again).
 */

export interface CartDraft {
  lines: CartLine[];
  channel: Channel;
  tableId: string;
}

const key = (deviceId: string) => `servana.counter.cart.${deviceId}`;

function store(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function saveCartDraft(deviceId: string, draft: CartDraft, storage: Storage | null = store()): void {
  try {
    if (draft.lines.length === 0) storage?.removeItem(key(deviceId));
    else storage?.setItem(key(deviceId), JSON.stringify(draft));
  } catch {
    // A full or blocked storage only loses the reload safety net.
  }
}

/** The saved cart, with lines of dishes the menu no longer has dropped. Null when there is nothing to give back. */
export function loadCartDraft(deviceId: string, hasDish: (id: string) => boolean, channels: readonly Channel[], storage: Storage | null = store()): CartDraft | null {
  try {
    const raw = storage?.getItem(key(deviceId));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<CartDraft>;
    if (!Array.isArray(value.lines)) return null;
    const lines = value.lines.filter(
      (l): l is CartLine => Boolean(l) && typeof l.key === "string" && typeof l.dishId === "string" && Number.isInteger(l.qty) && l.qty > 0 && Array.isArray(l.picks) && hasDish(l.dishId),
    );
    if (lines.length === 0) return null;
    const channel = channels.find((c) => c === value.channel) ?? channels[0];
    return { lines, channel, tableId: typeof value.tableId === "string" ? value.tableId : "" };
  } catch {
    return null;
  }
}
