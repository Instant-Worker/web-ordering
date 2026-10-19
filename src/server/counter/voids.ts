import { randomUUID } from "node:crypto";
import type { CounterContext } from "./context";
import { CounterError } from "./errors";
import { offlineColumns } from "./stock";

/*
 * Void events (#158, ADR-057). Each void is one `order_item_voids` row: a whole line, or part of it
 * ("1 dari 2"). A part is split off: the voided quantity becomes its own voided order item, with its
 * customizations copied at the same proportion, and the line that stays keeps the rest. Every reader
 * that already skips voided rows (totals, reports, day close, kitchen, POS mapping) stays right.
 *
 * Stock and ingredients follow the reason. Food the kitchen never got comes back. After the kitchen
 * ticket the cashier must say whether it was made: "sudah dibuat / bahan terbuang" (`wasted`) keeps
 * the stock out and moves its cost from the sale to waste; any other reason gives it back. The share
 * of a line's sale an event moves is counted in whole units, and the rupiah are cut so that the
 * events of one line always add up to its sale exactly.
 */

/*
 * When the kitchen has an item (#301, amending ADR-057): whichever comes first of its kitchen ticket
 * going out (to the printer or printed, not only queued: `kitchen_sent_at`, #363), the item or its order moving on from the queue (preparing, ready, served or completed),
 * and two minutes after it entered the order. Until then a cashier takes it off without a PIN, to fix
 * a slip; after it, a void needs `order.void` or a manager's PIN, as after a printed ticket. The two
 * minutes hold for every store, with a kitchen printer or without, so a warung without one is no
 * longer open to a void without PIN after the food was served. Items enter an order only when it is
 * placed, so the order is when the item came in; a scheduled order (ADR-043) comes in at its release,
 * and a guest order paid per order at the counter at its payment (#442).
 *
 * One clock per measurement (reviews of #305). An order placed online has the server's `placed_at`,
 * and the window runs to the server's `ctx.now` when the void arrives; a void that arrives late
 * through sync is only ever measured as later, never earlier. An order placed offline has the
 * tablet's `placed_at`, which the server cannot check, so the window is measured on the tablet's own
 * clock, from the order to the void, and only for a void the same tablet made offline that reaches
 * the server within 2 minutes of the order (`synced_at`). A tablet clock that is slow or fast then
 * cancels out. A void made online on an order that came through sync mixes the two clocks, so it is
 * treated as past the window. The answer is stored on the void (`order_item_voids.after_kitchen`),
 * and the shift report reads it rather than measuring again.
 * A void inside the window is still recorded and still counts in the cashier's shift score (ADR-053).
 */
export const VOID_CORRECTION_WINDOW_MS = 2 * 60_000;
const ITEM_MOVED_ON = new Set(["preparing", "ready", "served"]);
const ORDER_MOVED_ON = new Set(["preparing", "ready", "completed"]);

/** The order fields the window reads: `synced_at` is set when the order itself came through sync. */
export interface WindowOrder {
  status: string;
  placed_at: Date;
  synced_at: Date | null;
  device_id: string | null;
  /** A scheduled order's planned release (ADR-043): its kitchen tickets wait at least until then. */
  kitchen_release_at: Date | null;
  /**
   * When the server released it to the kitchen: a scheduled order at its release, a guest order paid
   * at the counter at its payment (#442); null while it is still held.
   */
  kitchen_released_at: Date | null;
  /** A guest order paid at the counter, not paid yet: nothing has reached the kitchen (#442). */
  kitchen_awaits_payment: boolean;
}

/** What the window reads of an item. */
export interface KitchenItem {
  /** A kitchen ticket with it went to the printer or was printed (0077), or a cashier reprinted it by hand. */
  kitchen_sent_at: Date | null;
  kitchen_status: string | null;
}

/** When the void happened, as the command carries it (`CounterContext`). */
export interface VoidClock {
  now: Date;
  at: Date;
  offline: boolean;
  device: { id: string };
}

/**
 * When the correction window of `order` closes on the server's clock: `"held"` while a scheduled
 * order waits for its release (open however long), a time for an order the server placed or released,
 * and null for an order that came through sync, whose window only the tablet's own clock can measure.
 */
export function correctionWindowEnd(order: WindowOrder): Date | "held" | null {
  // A guest order paid at the counter reaches the kitchen when it is paid (R-ORD-5-04, #442): until
  // then a slip is fixed without a PIN however long it waits, whatever its release time says.
  if (order.kitchen_awaits_payment) return "held";
  // A scheduled order reaches the kitchen when the server releases it (`kitchen_released_at`), not
  // when it was placed or when its release was planned (reviews of #305): the tick can be late, and a
  // pay-first order waits for its payment. Until then a slip is fixed without a PIN however long ago
  // it was rung up; after it the 2 minutes run from the release, on the server's clock.
  if (order.kitchen_release_at) {
    if (!order.kitchen_released_at) return "held";
    return new Date(order.kitchen_released_at.getTime() + VOID_CORRECTION_WINDOW_MS);
  }
  // Paid at the counter and released then (#442): the 2 minutes run from the payment, on the server's clock.
  if (order.kitchen_released_at) return new Date(order.kitchen_released_at.getTime() + VOID_CORRECTION_WINDOW_MS);
  if (!order.synced_at) return new Date(order.placed_at.getTime() + VOID_CORRECTION_WINDOW_MS);
  return null;
}

/** Whether a void at `clock` is still in the 2-minute correction window of `order`, on one clock. */
export function inCorrectionWindow(order: WindowOrder, clock: VoidClock): boolean {
  const end = correctionWindowEnd(order);
  if (end === "held") return true;
  if (end) return clock.now.getTime() <= end.getTime();
  // Placed offline: only the tablet that placed it, offline too, and soon after the server got the order.
  if (!clock.offline || order.device_id !== clock.device.id || !order.synced_at) return false;
  if (clock.now.getTime() - order.synced_at.getTime() > VOID_CORRECTION_WINDOW_MS) return false;
  const onTablet = clock.at.getTime() - order.placed_at.getTime();
  return onTablet >= 0 && onTablet <= VOID_CORRECTION_WINDOW_MS;
}

/**
 * The kitchen took the item whatever the clock says: a kitchen ticket with it went to the printer or
 * was printed (`kitchen_sent_at`, 0077; a ticket only queued does not count, #363), or it or its
 * order moved on from the queue.
 */
function kitchenTookItem(item: KitchenItem, order: WindowOrder): boolean {
  if (item.kitchen_sent_at) return true;
  if (item.kitchen_status && ITEM_MOVED_ON.has(item.kitchen_status)) return true;
  return ORDER_MOVED_ON.has(order.status);
}

/**
 * Whether voiding this item now, or cancelling an order that holds it (#363), needs `order.void` or a
 * manager's PIN.
 */
export function kitchenHasItem(
  item: KitchenItem,
  order: WindowOrder,
  clock: VoidClock,
): boolean {
  return kitchenTookItem(item, order) || !inCorrectionWindow(order, clock);
}

/**
 * Until when the item can still be taken off online without a PIN, for the countdown on Counter's
 * order sheet (#363): the same rule as `kitchenHasItem` for a void that arrives online at `now`. Null
 * when it already needs a PIN; `{ until: null }` while a scheduled order is held, with no end yet.
 *
 * `moneyKept`: the order's payments, or its bill's, still keep money. A void or cancel may then give
 * some back, and giving money back always needs a manager's PIN (`refundPinRule`, ADR-057), so the
 * sheet promises nothing (review 5569195150 of #380). This errs towards no label: a part-paid order
 * whose void would refund nothing also shows none.
 */
export function pinFreeVoid(
  item: KitchenItem & { voided_at: Date | null },
  order: WindowOrder,
  now: Date,
  money: { moneyKept: boolean } = { moneyKept: false },
): { until: Date | null } | null {
  if (money.moneyKept) return null;
  if (item.voided_at || kitchenTookItem(item, order)) return null;
  const end = correctionWindowEnd(order);
  if (end === "held") return { until: null };
  if (!end || now.getTime() > end.getTime()) return null;
  return { until: end };
}

export interface VoidLine {
  itemId: string;
  qty: number;
  /** "Sudah dibuat / bahan terbuang" for this line. Ignored for food the kitchen never got. */
  wasted?: boolean;
  /** Nobody answered `wasted` for this line, so it was defaulted to false (`answer_defaulted`). */
  answerDefaulted?: boolean;
}

export interface VoidOptions {
  reason: string;
  /** The answer for lines that carry none of their own. */
  wasted: boolean;
  approvalId: string | null;
}

interface ItemRow {
  id: string;
  parent_order_item_id: string | null;
  depth: number;
  qty: number;
  unit_price: string | number;
  voided_at: Date | null;
  kitchen_printed_at: Date | null;
  kitchen_sent_at: Date | null;
  kitchen_status: string | null;
}

/** Rounds half away from zero, so a negative movement rounds like its positive twin. */
const roundAway = (n: number) => Math.sign(n) * Math.round(Math.abs(n));

/** This event's part of a total `whole`: the units before it, then its own units, of `units` in all. */
export function eventShare(whole: number, before: number, own: number, units: number): number {
  if (units <= 0) return 0;
  return roundAway((whole * (before + own)) / units) - roundAway((whole * before) / units);
}

/** The item and every customization under it, top first. */
function subtree(items: readonly ItemRow[], rootId: string): ItemRow[] {
  const out = items.filter((item) => item.id === rootId);
  for (let i = 0; i < out.length; i++) out.push(...items.filter((item) => item.parent_order_item_id === out[i].id));
  return out;
}

/** Units of a line already split off by earlier void events. */
async function unitsVoidedBefore(ctx: CounterContext, sourceId: string): Promise<number> {
  const row = await ctx.db
    .selectFrom("order_item_voids")
    .select((eb) => eb.fn.sum<string | null>("qty").as("units"))
    .where("source_item_id", "=", sourceId)
    .executeTakeFirstOrThrow();
  return Number(row.units ?? 0);
}

/**
 * Voids the given top-level lines, each fully or in part, as one event per line. Returns the ids of
 * the voided rows (the split-off copies for a part), for the kitchen void ticket, and of the voided
 * top-level rows alone, for a refund's lines, and the void events.
 */
export async function voidLines(
  ctx: CounterContext,
  order: WindowOrder & { id: string },
  lines: readonly VoidLine[],
  opts: VoidOptions,
): Promise<{ itemIds: string[]; lineIds: string[]; eventIds: string[] }> {
  const orderId = order.id;
  const items = (await ctx.db
    .selectFrom("order_items")
    .select(["id", "parent_order_item_id", "depth", "qty", "unit_price", "voided_at", "kitchen_printed_at", "kitchen_sent_at", "kitchen_status"])
    .where("order_id", "=", orderId)
    .execute()) as ItemRow[];
  const voided: string[] = [];
  const lineIds: string[] = [];
  const eventIds: string[] = [];
  // This call voids every live line in full, so it ends the order (a cancel, or a void of the last
  // items). The order then keeps the totals of its last reprice (ADR-057), and its dish promos stay as
  // they were with them, so the reprint's discounts add up to the kept discount total.
  const asked = new Map<string, number>();
  for (const line of lines) asked.set(line.itemId, (asked.get(line.itemId) ?? 0) + line.qty);
  const ends = items.filter((item) => item.depth === 0 && !item.voided_at).every((item) => (asked.get(item.id) ?? 0) >= item.qty);

  for (const line of lines) {
    const top = items.find((item) => item.id === line.itemId)!;
    const rows = subtree(items, top.id);
    const before = await unitsVoidedBefore(ctx, top.id);
    const units = before + top.qty;
    // Only a printed ticket asks "was it made?" (PM, #301); `after_kitchen` follows the same rule as the PIN.
    // A queued ticket the kitchen never got asks nothing and records no waste (#420).
    const sent = Boolean(top.kitchen_sent_at);
    const afterKitchen = kitchenHasItem(top, order, ctx);
    const wasted = sent && (line.wasted ?? opts.wasted);
    const eventId = randomUUID();

    // Which row holds the void: the line itself, or a copy split off it. `pairs` maps each voided row
    // to the row whose sale it takes its share from.
    let pairs: { target: string; source: string }[];
    if (line.qty === top.qty) {
      pairs = rows.map((row) => ({ target: row.id, source: row.id }));
      await ctx.db
        .updateTable("order_items")
        .set({ voided_at: ctx.at, voided_by: ctx.actor.membershipId, void_reason: opts.reason })
        .where("id", "in", rows.map((row) => row.id))
        .where("voided_at", "is", null)
        .execute();
    } else {
      const copyOf = new Map(rows.map((row) => [row.id, randomUUID()]));
      const full = await ctx.db.selectFrom("order_items").selectAll().where("id", "in", rows.map((row) => row.id)).execute();
      // Parents first, so each copy's parent exists when it is inserted.
      for (const row of rows) {
        const original = full.find((f) => f.id === row.id)!;
        // A customization's quantity is its own per-unit count times the line's units, so it divides.
        const cut = (row.qty * line.qty) / top.qty;
        await ctx.db
          .insertInto("order_items")
          .values({
            ...original,
            id: copyOf.get(row.id)!,
            parent_order_item_id: row.parent_order_item_id ? copyOf.get(row.parent_order_item_id)! : null,
            qty: cut,
            line_total: Number(row.unit_price) * cut,
            kitchen_status: row.depth === 0 ? "cancelled" : null,
            voided_at: ctx.at,
            voided_by: ctx.actor.membershipId,
            void_reason: opts.reason,
          })
          .execute();
        const kept = row.qty - cut;
        await ctx.db.updateTable("order_items").set({ qty: kept, line_total: Number(row.unit_price) * kept }).where("id", "=", row.id).execute();
      }
      pairs = rows.map((row) => ({ target: copyOf.get(row.id)!, source: row.id }));
    }

    await ctx.db
      .insertInto("order_item_voids")
      .values({
        id: eventId,
        merchant_id: ctx.device.merchantId,
        store_id: ctx.device.storeId,
        order_id: orderId,
        order_item_id: pairs[0].target,
        source_item_id: line.qty === top.qty ? null : top.id,
        qty: line.qty,
        reason: opts.reason,
        wasted,
        answer_defaulted: sent && (line.answerDefaulted ?? false),
        after_kitchen: afterKitchen,
        approval_id: opts.approvalId,
        voided_by: ctx.actor.membershipId,
        created_at: ctx.at,
      })
      .execute();

    if (!ends) await cutLineDiscounts(ctx, orderId, top.id, line.qty, top.qty);
    await settleIngredients(ctx, orderId, eventId, pairs, { before, own: line.qty, units, wasted });
    await settleStock(ctx, pairs, { before, own: line.qty, units, wasted });
    voided.push(...pairs.map((pair) => pair.target));
    lineIds.push(pairs[0].target);
    eventIds.push(eventId);
  }
  return { itemIds: voided, lineIds, eventIds };
}

/**
 * A dish promo sits on its line (ADR-044). It goes with the line when the whole line is voided, and a
 * part void takes the voided units' share off it, so what stays is discounted for what stays: a
 * Rp30.000 promo on 3 plates is Rp20.000 after one plate is voided and Rp10.000 after two. Not called
 * when the void ends the order: a cancelled order keeps its promos with its totals.
 */
async function cutLineDiscounts(ctx: CounterContext, orderId: string, itemId: string, voidedQty: number, lineQty: number) {
  const discounts = await ctx.db
    .selectFrom("order_discounts")
    .select(["id", "amount"])
    .where("order_id", "=", orderId)
    .where("order_item_id", "=", itemId)
    .where("crm_voucher_redemption_id", "is", null)
    .execute();
  for (const discount of discounts) {
    const amount = Number(discount.amount);
    const left = voidedQty >= lineQty ? 0 : amount - eventShare(amount, 0, voidedQty, lineQty);
    if (left <= 0) await ctx.db.deleteFrom("order_discounts").where("id", "=", discount.id).execute();
    else await ctx.db.updateTable("order_discounts").set({ amount: left }).where("id", "=", discount.id).execute();
  }
}

interface Share {
  before: number;
  own: number;
  units: number;
  wasted: boolean;
}

/** Ingredients the line's sale took (ADR-051): this event's share comes back, or goes to waste. */
async function settleIngredients(ctx: CounterContext, orderId: string, voidId: string, pairs: readonly { target: string; source: string }[], share: Share) {
  const sources = pairs.map((pair) => pair.source);
  const sales = await ctx.db
    .selectFrom("ingredient_movements")
    .select(["order_item_id", "ingredient_id", "store_id", "qty_milli", "value"])
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("order_id", "=", orderId)
    .where("type", "=", "sale")
    .where("order_item_id", "in", sources)
    .execute();
  const rows = [];
  for (const sale of sales) {
    const target = pairs.find((pair) => pair.source === sale.order_item_id)!.target;
    const qty = eventShare(Number(sale.qty_milli), share.before, share.own, share.units);
    const value = eventShare(Number(sale.value), share.before, share.own, share.units);
    if (qty === 0) continue;
    const base = {
      merchant_id: ctx.device.merchantId,
      store_id: sale.store_id,
      ingredient_id: sale.ingredient_id,
      order_id: orderId,
      order_item_id: target,
      void_id: voidId,
      created_by: ctx.actor.membershipId,
    };
    // The sale is undone for this share either way; made food then leaves again as waste.
    rows.push({ ...base, type: "sale_void", qty_milli: -qty, value: -value });
    if (share.wasted) rows.push({ ...base, type: "waste", qty_milli: qty, value, reason: "Sudah dibuat / bahan terbuang" });
  }
  if (rows.length) await ctx.db.insertInto("ingredient_movements").values(rows).execute();
}

/** Finished-goods stock (a croissant, a canned drink): the same rule as ingredients. */
async function settleStock(ctx: CounterContext, pairs: readonly { target: string; source: string }[], share: Share) {
  const sales = await ctx.db
    .selectFrom("stock_movements")
    .select(["order_item_id", "dish_id", "shift_id", "qty"])
    .where("store_id", "=", ctx.device.storeId)
    .where("type", "=", "sale")
    .where("order_item_id", "in", pairs.map((pair) => pair.source))
    .execute();
  const rows = [];
  for (const sale of sales) {
    const target = pairs.find((pair) => pair.source === sale.order_item_id)!.target;
    // In thousandths, as numeric(12,3) holds it.
    const milli = eventShare(Math.round(Number(sale.qty) * 1000), share.before, share.own, share.units);
    if (milli === 0) continue;
    const base = {
      store_id: ctx.device.storeId,
      dish_id: sale.dish_id,
      order_item_id: target,
      shift_id: sale.shift_id,
      created_by: ctx.actor.membershipId,
      ...offlineColumns(ctx),
    };
    rows.push({ ...base, type: "sale_void", qty: (-milli / 1000).toFixed(3) });
    if (share.wasted) rows.push({ ...base, type: "waste", qty: (milli / 1000).toFixed(3), reason: "Sudah dibuat / bahan terbuang" });
  }
  if (rows.length) await ctx.db.insertInto("stock_movements").values(rows).execute();
}

/** Turns `itemIds` (whole lines) and `lines` into one checked list of top-level lines still open. */
export function normalizeVoidLines(
  items: readonly { id: string; depth: number; qty: number; voided_at: Date | null }[],
  input: { itemIds?: readonly string[]; lines?: readonly VoidLine[] },
): VoidLine[] {
  const asked: { itemId: string; qty: number | null; wasted?: boolean }[] = [
    ...(input.itemIds ?? []).map((itemId) => ({ itemId, qty: null })),
    ...(input.lines ?? []),
  ];
  if (asked.length === 0) throw new CounterError("invalid_input", "Pilih item yang dibatalkan.", { field: "lines" });
  const out = new Map<string, VoidLine>();
  for (const { itemId, qty, wasted } of asked) {
    const item = items.find((i) => i.id === itemId);
    if (!item) throw new CounterError("not_found", "Item tidak ada di pesanan ini.", { itemId });
    if (item.depth !== 0) throw new CounterError("unprocessable", "Void dilakukan per item, bukan per pilihan.", { itemId });
    if (item.voided_at) continue;
    if (out.has(itemId)) throw new CounterError("invalid_input", "Item yang sama disebut dua kali.", { itemId });
    const want = qty ?? item.qty;
    if (want > item.qty) throw new CounterError("unprocessable", `Item ini tinggal ${item.qty}.`, { itemId, qty: item.qty });
    out.set(itemId, wasted === undefined ? { itemId, qty: want } : { itemId, qty: want, wasted });
  }
  return [...out.values()];
}

/** Records the manager's approval on void events written before it was checked (a refund's PIN, #158). */
export async function setVoidApproval(ctx: CounterContext, eventIds: readonly string[], approvalId: string) {
  if (eventIds.length === 0) return;
  await ctx.db.updateTable("order_item_voids").set({ approval_id: approvalId }).where("id", "in", [...eventIds]).execute();
}
