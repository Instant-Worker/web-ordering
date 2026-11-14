import { nativeBridge } from "@/lib/printing/bridge";
import { cartTotals, lineTotal, pickLabels, type CartDiscount, type CartLine, type MenuIndex } from "./cart";
import { readBrand, type CounterBrand } from "./brand";
import type { Channel, Snapshot } from "./types";

/*
 * The customer display (KSR-08): the second screen of a T-series till, facing the guest. It shows the
 * running cart, the total, a thank-you and the merchant's brand; nothing else. Nothing personal goes
 * to it: no customer name, phone number, line note or discount reason. The cashier's screen builds a
 * `DisplayState` and sends it; the display page only draws what it receives and checks it first.
 *
 * Transport [A, not tried on a real T2]: the display is a second page, `/counter/display`, in another
 * window (a browser) or another WebView (the Android shell on the second display). BroadcastChannel
 * carries the state between two pages of the same origin and browser profile. A shell that cannot share
 * it can offer `showCustomerDisplay` on the bridge and push states itself through
 * `window.ServanaCustomerDisplay.update`.
 */

export const DISPLAY_PATH = "/counter/display";
const CHANNEL_NAME = "servana-customer-display";
const SETTING_KEY = "servana.counter.customer-display";

const MAX_LINES = 60;
const MAX_TEXT = 120;

export interface DisplayLine {
  name: string;
  qty: number;
  /** Option names, comma separated; never the cashier's note. */
  options: string;
  total: number;
}

export interface DisplayRow {
  label: string;
  amount: number;
}

export type DisplayState =
  | { phase: "idle"; brand: CounterBrand }
  | { phase: "cart"; brand: CounterBrand; lines: DisplayLine[]; rows: DisplayRow[]; grandTotal: number }
  | { phase: "thanks"; brand: CounterBrand; grandTotal: number };

type Wire = { kind: "state"; state: unknown } | { kind: "hello" };

/** A brand as `readBrand` returned it (what the cashier's screen sends), checked again by the same rules. */
function brandFromWire(raw: unknown): CounterBrand {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return readBrand({ name: b.name, markUrl: b.markUrl, palette: b.colors });
}

const text = (value: unknown, max = MAX_TEXT): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
const rupiah = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) ? value : null);

/** The cart as the guest may see it. Prices are integer rupiah, as the cashier's screen computed them. */
export function buildCartState(
  snapshot: Pick<Snapshot, "pricing" | "brand">,
  index: MenuIndex,
  lines: readonly CartLine[],
  channel: Channel,
  discount: CartDiscount | null,
): DisplayState {
  const brand = readBrand(snapshot.brand);
  if (lines.length === 0) return { phase: "idle", brand };
  const totals = cartTotals(snapshot, index, lines, channel, discount);
  const rows: DisplayRow[] = [];
  // The same rows as the cashier's totals, so the guest and the cashier read one bill.
  if (totals.subtotal !== totals.grandTotal) rows.push({ label: "Subtotal", amount: totals.subtotal });
  if (totals.discountTotal > 0) rows.push({ label: "Diskon", amount: -totals.discountTotal });
  for (const charge of totals.charges) rows.push({ label: `${charge.name}${charge.isInclusive ? " (termasuk)" : ""}`, amount: charge.amount });
  if (totals.roundingAmount !== 0) rows.push({ label: "Pembulatan", amount: totals.roundingAmount });
  return {
    phase: "cart",
    brand,
    lines: lines.slice(0, MAX_LINES).map((line) => ({
      name: index.dishes.get(line.dishId)?.name ?? "Menu",
      qty: line.qty,
      options: pickLabels(index, line.picks).join(", "),
      total: lineTotal(index, line, channel),
    })),
    rows,
    grandTotal: totals.grandTotal,
  };
}

/** Whether the guest screen says thanks: after a payment, while its sheet is open or once the cart is empty (#1393). */
export function showsThanks(thanks: number | null, lineCount: number, paying: boolean): boolean {
  return thanks !== null && (lineCount === 0 || paying);
}

export function thanksState(snapshot: Pick<Snapshot, "brand">, grandTotal: number): DisplayState {
  return { phase: "thanks", brand: readBrand(snapshot.brand), grandTotal };
}

/** What arrived, or null. The display never trusts the sender: unknown shapes are dropped, text is cut. */
export function parseDisplayState(raw: unknown): DisplayState | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const brand = brandFromWire(value.brand);
  if (value.phase === "idle") return { phase: "idle", brand };
  const grandTotal = rupiah(value.grandTotal);
  if (grandTotal === null) return null;
  if (value.phase === "thanks") return { phase: "thanks", brand, grandTotal };
  if (value.phase !== "cart" || !Array.isArray(value.lines) || !Array.isArray(value.rows)) return null;
  const lines: DisplayLine[] = [];
  for (const entry of value.lines.slice(0, MAX_LINES)) {
    const line = (entry ?? {}) as Record<string, unknown>;
    const total = rupiah(line.total);
    const qty = typeof line.qty === "number" && Number.isInteger(line.qty) && line.qty > 0 && line.qty <= 999 ? line.qty : null;
    if (total === null || qty === null) return null;
    lines.push({ name: text(line.name) || "Menu", qty, options: text(line.options, 240), total });
  }
  const rows: DisplayRow[] = [];
  for (const entry of value.rows.slice(0, 12)) {
    const row = (entry ?? {}) as Record<string, unknown>;
    const amount = rupiah(row.amount);
    if (amount === null) return null;
    rows.push({ label: text(row.label, 60), amount });
  }
  return { phase: "cart", brand, lines, rows, grandTotal };
}

/* ── The setting: on or off for this device, local like the printers (ADR-110) ─────────────────── */

export function readDisplayEnabled(): boolean {
  try {
    return window.localStorage.getItem(SETTING_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeDisplayEnabled(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(SETTING_KEY, "1");
    else window.localStorage.removeItem(SETTING_KEY);
  } catch {
    // The switch simply does not stick; the display still works until the next start.
  }
}

/* ── Transport ─────────────────────────────────────────────────────────────────────────────────── */

function open(): BroadcastChannel | null {
  return typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL_NAME);
}

/**
 * The cashier's side. Sends the state now and again whenever a display page says hello (it opened after
 * the last state). Returns a function that stops it.
 */
export function startDisplaySender(): { send(state: DisplayState): void; stop(): void } {
  const channel = open();
  let last: DisplayState | null = null;
  const push = (state: DisplayState) => {
    channel?.postMessage({ kind: "state", state } satisfies Wire);
    const bridge = nativeBridge();
    // The shell, when it keeps its own second WebView, gets the same JSON.
    void Promise.resolve(bridge?.updateCustomerDisplay?.(JSON.stringify(state))).catch(() => undefined);
  };
  if (channel) {
    channel.onmessage = (event: MessageEvent<Wire>) => {
      if (event.data?.kind === "hello" && last) push(last);
    };
  }
  return {
    send(state) {
      last = state;
      push(state);
    },
    stop() {
      channel?.close();
    },
  };
}

/** The display's side. Asks for the current state, calls `onState` for each valid one; returns an unsubscribe. */
export function listenForDisplayState(onState: (state: DisplayState) => void): () => void {
  const channel = open();
  const accept = (raw: unknown) => {
    const state = parseDisplayState(raw);
    if (state) onState(state);
  };
  if (channel) {
    channel.onmessage = (event: MessageEvent<Wire>) => {
      if (event.data?.kind === "state") accept(event.data.state);
    };
    channel.postMessage({ kind: "hello" } satisfies Wire);
  }
  // The shell pushes JSON through this when it hosts the display itself.
  const host = window as unknown as { ServanaCustomerDisplay?: { update(json: string): void } };
  host.ServanaCustomerDisplay = {
    update(json) {
      try {
        accept(JSON.parse(json));
      } catch {
        // A malformed push is ignored; the last good state stays on screen.
      }
    },
  };
  return () => {
    channel?.close();
    delete host.ServanaCustomerDisplay;
  };
}
