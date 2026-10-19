import { formatRupiah } from "@/lib/printing/layout";
import { computeOrderTotals, percentOf, type OrderTotals } from "@/server/pricing/order-pricing";
import type { Channel, Snapshot, SnapshotDish, SnapshotGroup } from "./types";

/*
 * The cashier's cart, priced the way the server prices it (src/server/counter/orders.ts): an option's
 * quantity is per unit of the line above it, its price is per unit, and customization groups need
 * between minSelect and maxSelect picks. The server prices the order again and refuses it if the total
 * the cashier saw (`expectedGrandTotal`) is no longer right.
 */

export interface OptionPick {
  optionId: string;
  qty: number;
  picks: OptionPick[];
}

export interface CartLine {
  key: string;
  dishId: string;
  qty: number;
  note: string;
  picks: OptionPick[];
  /** The price the cashier typed for one unit of an open-price dish. */
  price?: number;
}

export interface MenuIndex {
  dishes: Map<string, SnapshotDish>;
  /** Group and option for each option id. */
  options: Map<string, { group: SnapshotGroup; option: SnapshotGroup["options"][number] }>;
  /** How many of one dish an order may hold, across its lines; null when the snapshot does not say. */
  maxQtyPerItem: number | null;
}

export function indexMenu(snapshot: Pick<Snapshot, "menu">): MenuIndex {
  const dishes = new Map(snapshot.menu.dishes.map((d) => [d.id, d]));
  const options = new Map<string, { group: SnapshotGroup; option: SnapshotGroup["options"][number] }>();
  for (const dish of snapshot.menu.dishes) for (const group of dish.groups) for (const option of group.options) options.set(option.id, { group, option });
  return { dishes, options, maxQtyPerItem: snapshot.menu.maxQtyPerItem ?? null };
}

/*
 * The store's maximum per dish, as the server counts it (src/lib/ordering/dish-limit.ts): every line of
 * the dish together. The till stops adding at the maximum instead of letting the order be refused.
 */

/** How many more of a dish the order can take; `exceptKey` leaves out the line being edited. Infinity when there is no maximum. */
export function dishRoom(index: Pick<MenuIndex, "maxQtyPerItem">, lines: readonly CartLine[], dishId: string, exceptKey?: string | null): number {
  if (index.maxQtyPerItem === null) return Number.POSITIVE_INFINITY;
  const held = lines.filter((l) => l.dishId === dishId && l.key !== exceptKey).reduce((sum, l) => sum + l.qty, 0);
  return Math.max(0, index.maxQtyPerItem - held);
}

/** What the till says when a dish is at the maximum; the same words as the server's refusal. */
export function qtyLimitMessage(maxQty: number, dishName: string): string {
  return `Maksimal ${maxQty} ${dishName} per pesanan, sesuai pengaturan toko.`;
}

export function dishPriceFor(dish: SnapshotDish, channel: Channel): number | null {
  return dish.price[channel] ?? null;
}

/**
 * A choice whose item is sold out, or not sold on this channel at the store (Studio's price per store),
 * reads "Habis" and cannot be picked: the server refuses it anyway ("… sedang tidak tersedia", #397).
 */
export function optionSoldOut(index: MenuIndex, childDishId: string, channel: Channel): boolean {
  const child = index.dishes.get(childDishId);
  return Boolean(child && (child.soldOut || child.available[channel] === false));
}

export function canSell(dish: SnapshotDish, channel: Channel): boolean {
  return !dish.soldOut && Boolean(dish.available[channel]) && dishPriceFor(dish, channel) !== null;
}

/** Price of one unit of a line: the dish (or the price typed for an open-price dish) plus its options, each option counted per unit of its parent. */
export function unitPrice(index: MenuIndex, dishId: string, picks: readonly OptionPick[], channel: Channel, typed?: number): number {
  return basePrice(index, dishId, channel, typed) + picksPrice(index, picks, channel);
}

function basePrice(index: MenuIndex, dishId: string, channel: Channel, typed: number | undefined): number {
  const dish = index.dishes.get(dishId);
  if (!dish) return 0;
  return dish.openPrice ? (typed ?? 0) : (dishPriceFor(dish, channel) ?? 0);
}

/** What is wrong with the price typed for an open-price dish, the way the server checks it; null when it is fine. */
export function openPriceProblem(dish: SnapshotDish, typed: number | null): string | null {
  if (!dish.openPrice) return null;
  if (typed === null) return `Isi harga ${dish.name}.`;
  const { min, max } = dish.openPrice;
  if (!Number.isSafeInteger(typed) || typed < min || typed > max) {
    return `Harga ${dish.name} antara Rp ${formatRupiah(min)} dan Rp ${formatRupiah(max)}.`;
  }
  return null;
}

function picksPrice(index: MenuIndex, picks: readonly OptionPick[], channel: Channel): number {
  let total = 0;
  for (const pick of picks) {
    const entry = index.options.get(pick.optionId);
    if (!entry) continue;
    total += pick.qty * ((entry.option.priceDelta[channel] ?? 0) + picksPrice(index, pick.picks, channel));
  }
  return total;
}

export function lineTotal(index: MenuIndex, line: CartLine, channel: Channel): number {
  return line.qty * unitPrice(index, line.dishId, line.picks, channel, line.price);
}

export interface PickProblem {
  groupId: string;
  groupName: string;
  message: string;
}

/** What is still missing or too much in a dish's customizations, at every level. */
export function pickProblems(index: MenuIndex, dishId: string, picks: readonly OptionPick[]): PickProblem[] {
  const dish = index.dishes.get(dishId);
  if (!dish) return [];
  const problems: PickProblem[] = [];
  for (const group of dish.groups) {
    const count = picks.filter((p) => group.options.some((o) => o.id === p.optionId)).reduce((sum, p) => sum + p.qty, 0);
    const max = group.maxSelect ?? Number.POSITIVE_INFINITY;
    if (count < group.minSelect) {
      problems.push({
        groupId: group.id,
        groupName: group.name,
        message: group.minSelect === 1 && max === 1 ? `Pilih satu ${group.name}` : `Pilih minimal ${group.minSelect} ${group.name}`,
      });
    } else if (count > max) {
      problems.push({ groupId: group.id, groupName: group.name, message: `${group.name} paling banyak ${max}` });
    }
  }
  for (const pick of picks) {
    const entry = index.options.get(pick.optionId);
    if (entry) problems.push(...pickProblems(index, entry.option.dishId, pick.picks));
  }
  return problems;
}

/** The picks a dish starts with: every default option, and the defaults below them. */
export function defaultPicks(index: MenuIndex, dishId: string): OptionPick[] {
  const dish = index.dishes.get(dishId);
  if (!dish) return [];
  return dish.groups.flatMap((group) =>
    group.options.filter((o) => o.isDefault).map((o) => ({ optionId: o.id, qty: 1, picks: defaultPicks(index, o.dishId) })),
  );
}

/** Two lines with the same dish, picks, note and typed price are one line with a bigger quantity. */
export function sameLine(
  a: Pick<CartLine, "dishId" | "picks" | "note" | "price">,
  b: Pick<CartLine, "dishId" | "picks" | "note" | "price">,
): boolean {
  return a.dishId === b.dishId && a.note.trim() === b.note.trim() && a.price === b.price && picksKey(a.picks) === picksKey(b.picks);
}

function picksKey(picks: readonly OptionPick[]): string {
  return [...picks]
    .sort((x, y) => x.optionId.localeCompare(y.optionId))
    .map((p) => `${p.optionId}x${p.qty}(${picksKey(p.picks)})`)
    .join(",");
}

export function addLine(lines: readonly CartLine[], line: CartLine): CartLine[] {
  const existing = lines.find((l) => sameLine(l, line));
  if (existing) return lines.map((l) => (l === existing ? { ...l, qty: l.qty + line.qty } : l));
  return [...lines, line];
}

export function setQty(lines: readonly CartLine[], key: string, qty: number): CartLine[] {
  return qty <= 0 ? lines.filter((l) => l.key !== key) : lines.map((l) => (l.key === key ? { ...l, qty } : l));
}

export interface CartDiscount {
  kind: "amount" | "percent";
  value: string;
  reason: string;
}

export function discountValue(discount: CartDiscount | null, subtotal: number): number {
  if (!discount) return 0;
  if (discount.kind === "amount") return Math.min(Math.max(Math.trunc(Number(discount.value) || 0), 0), subtotal);
  // Same rule and rounding as the server (percentOf): up to three decimals, above 0 and at most 100.
  if (!/^\d{1,3}(\.\d{1,3})?$/.test(discount.value) || Number(discount.value) <= 0 || Number(discount.value) > 100) return 0;
  return Math.min(percentOf(subtotal, discount.value), subtotal);
}

export function cartTotals(
  snapshot: Pick<Snapshot, "pricing">,
  index: MenuIndex,
  lines: readonly CartLine[],
  channel: Channel,
  discount: CartDiscount | null,
): OrderTotals {
  const priced = lines.flatMap((line) => pricedLines(index, line.dishId, line.qty, line.picks, channel, line.price));
  const subtotal = priced.reduce((sum, l) => sum + l.lineTotal, 0);
  const pricing = snapshot.pricing[channel] ?? { rules: [], rounding: "none" as const };
  return computeOrderTotals({ lines: priced, discount: discountValue(discount, subtotal), rules: pricing.rules, rounding: pricing.rounding });
}

/** Every priced row the server stores, with its tax category, so exempt categories are honoured. */
function pricedLines(index: MenuIndex, dishId: string, qty: number, picks: readonly OptionPick[], channel: Channel, typed?: number) {
  const dish = index.dishes.get(dishId);
  const rows = [{ lineTotal: qty * basePrice(index, dishId, channel, typed), taxCategoryId: dish?.taxCategoryId ?? null }];
  for (const pick of picks) {
    const entry = index.options.get(pick.optionId);
    if (!entry) continue;
    const units = qty * pick.qty;
    const child = index.dishes.get(entry.option.dishId);
    rows.push({ lineTotal: units * (entry.option.priceDelta[channel] ?? 0), taxCategoryId: child?.taxCategoryId ?? null });
    rows.push(...pricedLines(index, entry.option.dishId, units, pick.picks, channel).slice(1));
  }
  return rows;
}

interface OptionPayload {
  id: string;
  optionId: string;
  qty: number;
  options?: OptionPayload[];
}

/** The `items` of POST orders. Ids are made here, once, so a retry of the same order sends the same ids. */
export function orderItems(lines: readonly CartLine[], newId: () => string) {
  const options = (picks: readonly OptionPick[]): OptionPayload[] =>
    picks.map((p) => ({ id: newId(), optionId: p.optionId, qty: p.qty, ...(p.picks.length ? { options: options(p.picks) } : {}) }));
  return lines.map((line) => ({
    id: newId(),
    dishId: line.dishId,
    qty: line.qty,
    ...(line.price !== undefined ? { unitPrice: line.price } : {}),
    ...(line.note.trim() ? { note: line.note.trim() } : {}),
    ...(line.picks.length ? { options: options(line.picks) } : {}),
  }));
}

/** Labels for the options on a cart line, e.g. ["Oat milk", "2× Extra shot"]. */
export function pickLabels(index: MenuIndex, picks: readonly OptionPick[]): string[] {
  return picks.flatMap((p) => {
    const entry = index.options.get(p.optionId);
    if (!entry) return [];
    const label = p.qty > 1 ? `${p.qty}× ${entry.option.name}` : entry.option.name;
    return [label, ...pickLabels(index, p.picks).map((child) => `${entry.option.name}: ${child}`)];
  });
}
