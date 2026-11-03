import type { CartLine, CartState, MenuSnapshot, SelectedModifierOption, ServiceMode } from "@/types/ordering";
import { lineMeetsGroupRules, mergeCartLine, repriceCartLines } from "./cart";
import { findSelectedOption, optionMaxQty } from "./customization";

/*
 * The guest's cart kept in this browser (#164), so a reload or a switch to a payment app does not lose
 * it. A cart is not a reservation: what comes back is checked against the menu the page just loaded,
 * repriced, and the server prices it again at checkout. The checkout key travels with it, so sending
 * the same cart again after a reload returns the order already placed instead of a second one.
 */

const VERSION = 1;
/** Assumption: a cart older than this is yesterday's visit, not an interrupted one. */
export const CART_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export interface StoredCheckout {
  signature: string;
  key: string;
}

export interface RestoredCart {
  cart: CartState;
  attempt: StoredCheckout | null;
  /**
   * Every line id the tab that saved this cart had held or read (#500 review), so another tab can tell a
   * line that tab removed from one it never saw. Null on a cart saved without it.
   */
  known: string[] | null;
  /**
   * The dishes of saved lines whose choices no longer fit the menu (an option gone, or taken more often
   * than Studio now allows), dropped here, so the page can say so (#525 QA N3). One name per line.
   */
  dropped: string[];
}

/**
 * How many line ids a tab remembers in `known` (#500, #514). Older ids fall off first, which is a
 * trade-off and not a guarantee: on a table kept open long enough for its tabs to have held more
 * than 200 lines, a tab left open since the start can bring back a line another tab removed, once
 * that line's id has fallen off the other tab's `known`. The cap keeps every save small, since the
 * whole list is written with each change. A guest seeing a line come back can remove it again, and
 * the server prices only what is sent at checkout, so nothing is ordered without being seen.
 */
export const KNOWN_IDS_MAX = 200;

/** One cart per merchant, store and table: a cart from table 3 does not follow the guest to the takeaway link. */
export function cartStorageKey(tenantId: string, storeId: string, tableId: string | null | undefined): string {
  return `servana-order-cart:${tenantId}:${storeId}:${tableId ?? "-"}`;
}

/** `known` with these lines' ids added at the end (moved there if already in), capped at KNOWN_IDS_MAX. */
export function rememberLineIds(known: readonly string[], lines: readonly CartLine[]): string[] {
  const ids = new Set(lines.map((line) => line.id));
  return [...known.filter((id) => !ids.has(id)), ...ids].slice(-KNOWN_IDS_MAX);
}

export function serializeCart(cart: CartState, attempt: StoredCheckout | null, now: number, known?: readonly string[]): string {
  return JSON.stringify({ v: VERSION, savedAt: now, cart, attempt, ...(known ? { known: known.slice(-KNOWN_IDS_MAX) } : {}) });
}

const isText = (value: unknown): value is string => typeof value === "string";
const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0 && (value as number) <= 999;
const isRupiah = (value: unknown): value is number => Number.isInteger(value);

function readOption(value: unknown): SelectedModifierOption | null {
  if (!value || typeof value !== "object") return null;
  const o = value as Record<string, unknown>;
  if (!isText(o.modifierGroupId) || !isText(o.modifierGroupName) || !isText(o.modifierOptionId) || !isText(o.modifierOptionName) || !isRupiah(o.priceDeltaRupiah)) {
    return null;
  }
  // Absent on a cart saved before nested customizations (#364): the option is then at level 1.
  const parents = o.parentOptionIds;
  if (parents !== undefined && (!Array.isArray(parents) || parents.length > 10 || !parents.every(isText))) return null;
  // Absent on a cart saved before options could be taken more than once (#447): the option is then taken once.
  const quantity = o.quantity;
  if (quantity !== undefined && (!Number.isInteger(quantity) || (quantity as number) < 2 || (quantity as number) > 99)) return null;
  return {
    modifierGroupId: o.modifierGroupId,
    modifierGroupName: o.modifierGroupName,
    modifierOptionId: o.modifierOptionId,
    modifierOptionName: o.modifierOptionName,
    priceDeltaRupiah: o.priceDeltaRupiah,
    ...(parents?.length ? { parentOptionIds: [...(parents as string[])] } : {}),
    ...(quantity !== undefined ? { quantity: quantity as number } : {}),
  };
}

function readLine(value: unknown, tenantId: string): CartLine | null {
  if (!value || typeof value !== "object") return null;
  const l = value as Record<string, unknown>;
  if (!isText(l.id) || l.tenantId !== tenantId || !isText(l.menuSnapshotId) || !isText(l.menuItemId) || !isText(l.menuItemName)) return null;
  if (!isRupiah(l.basePriceRupiah) || !isCount(l.quantity) || !isText(l.note) || !Array.isArray(l.selectedModifierOptions)) return null;
  const options = l.selectedModifierOptions.map(readOption);
  if (options.some((option) => option === null)) return null;
  return {
    id: l.id,
    tenantId,
    menuSnapshotId: l.menuSnapshotId,
    menuItemId: l.menuItemId,
    menuItemName: l.menuItemName,
    basePriceRupiah: l.basePriceRupiah,
    quantity: l.quantity,
    selectedModifierOptions: options as SelectedModifierOption[],
    note: l.note,
  };
}

/**
 * The stored cart if it belongs to this merchant and is recent, with lines whose dish or option is no
 * longer on the menu dropped and the rest repriced; null when there is nothing to bring back.
 */
export function restoreCart(
  raw: string | null,
  context: {
    tenantId: string;
    serviceModes: ServiceMode[];
    menuFor: (mode: ServiceMode | null) => MenuSnapshot;
    now: number;
    /** Return an emptied cart rather than null when every line was dropped for changed choices, so the page can say so. */
    keepEmpty?: boolean;
  },
): RestoredCart | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const stored = parsed as Record<string, unknown>;
  if (stored.v !== VERSION || typeof stored.savedAt !== "number" || context.now - stored.savedAt > CART_MAX_AGE_MS || stored.savedAt > context.now + 60_000) return null;
  const cart = stored.cart as Record<string, unknown> | null;
  if (!cart || typeof cart !== "object" || cart.tenantId !== context.tenantId || !Array.isArray(cart.lines)) return null;

  const mode = context.serviceModes.includes(cart.serviceMode as ServiceMode) ? (cart.serviceMode as ServiceMode) : (context.serviceModes[0] ?? null);
  const menu = context.menuFor(mode);
  const items = new Map(menu.menuItems.map((item) => [item.id, item]));
  const dropped: string[] = [];
  const lines = cart.lines
    .map((line) => readLine(line, context.tenantId))
    .filter((line): line is CartLine => {
      const item = line && items.get(line.menuItemId);
      if (!item) return false;
      // An option the menu no longer has there, or no longer lets be taken that often (#447), drops the line.
      // A group whose maximum was lowered, or whose minimum was raised, drops it too (#526).
      const fits =
        line.selectedModifierOptions.every((option) => {
          const found = findSelectedOption(item.modifierGroups, option);
          return found !== null && (option.quantity ?? 1) <= optionMaxQty(found.option);
        }) && lineMeetsGroupRules(item, line.selectedModifierOptions);
      if (!fits) dropped.push(line.menuItemName);
      return fits;
    });
  if (!lines.length && !(context.keepEmpty && dropped.length)) return null;

  const attempt = stored.attempt as Record<string, unknown> | null;
  const known = stored.known;
  return {
    cart: { tenantId: context.tenantId, serviceMode: mode, lines: repriceCartLines(lines, menu) },
    attempt: attempt && isText(attempt.signature) && isText(attempt.key) ? { signature: attempt.signature, key: attempt.key } : null,
    known: Array.isArray(known) && known.length <= KNOWN_IDS_MAX && known.every(isText) ? [...known] : null,
    dropped,
  };
}

/** One line's content, field by field, so two copies compare equal whatever order their fields were written in. */
function lineContent(line: CartLine): string {
  return JSON.stringify([
    line.tenantId,
    line.menuSnapshotId,
    line.menuItemId,
    line.menuItemName,
    line.basePriceRupiah,
    line.quantity,
    line.note,
    line.selectedModifierOptions.map((o) => [o.modifierGroupId, o.modifierOptionId, o.modifierOptionName, o.priceDeltaRupiah, o.parentOptionIds ?? [], o.quantity ?? 1]),
  ]);
}

/**
 * Whether two carts hold the same lines, by id and content and in any order, so a write from another tab
 * that changes nothing is not news (#390).
 */
export function sameCartLines(a: readonly CartLine[], b: readonly CartLine[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(a.map((line) => [line.id, lineContent(line)]));
  return b.every((line) => byId.get(line.id) === lineContent(line));
}

/**
 * The cart this tab keeps when another tab saved `incoming` (#390). The other tab's lines win, its version
 * of a line included. A line only this tab has stays when the other tab never saw it (an add here not yet
 * saved there, so two adds at once both survive) and goes when the other tab saw it and removed it.
 * `seenIds` are the line ids the other tab had seen: the `known` it saved with its cart, or, for a cart
 * saved without it, the lines of the last cart this tab read from storage.
 */
export function adoptOtherTabCart(local: readonly CartLine[], incoming: readonly CartLine[], seenIds: ReadonlySet<string>): CartLine[] {
  const incomingIds = new Set(incoming.map((line) => line.id));
  let merged = [...incoming];
  for (const line of local) {
    if (incomingIds.has(line.id) || seenIds.has(line.id)) continue;
    // The same dish, choices and note as an incoming line adds to it, as adding it again would.
    merged = mergeCartLine(merged, line, () => line.id);
  }
  return merged;
}
