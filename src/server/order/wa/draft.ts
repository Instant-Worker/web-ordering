import "server-only";
import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import { loadTestList } from "@/server/crm-bridge";
import { onTestList } from "@/server/crm/test-customers";
import type { DB } from "@/server/db/types";
import { GuestOrderError, parseGuestQuoteInput, placeGuestOrder, quoteGuestOrder, type GuestItemInput, type GuestOrderInput, type GuestQuote, type PlacedGuestOrder } from "../place";

/*
 * The draft an order from WhatsApp is built in (ADR-090, part a). It holds what the guest chose and never a
 * price: the price is read from the menu each time the draft is quoted, with the same checks as the web cart
 * (quoteGuestOrder), and the total the guest read is kept with a hash so "BENAR" confirms exactly that.
 * Nothing here talks to WhatsApp, to a payment provider or to the POS: the order is saved paid-at-the-counter
 * and reaches the POS only when Counter records it paid in full, as every counter order does.
 */

/** A draft with no message for this long is closed. */
export const WA_DRAFT_TTL_MS = 30 * 60_000;
/** An order paid at the counter can still be cancelled or replaced by the guest for this long. */
export const WA_OPEN_ORDER_MS = 2 * 60 * 60_000;

/** `awaiting_choice`: the guest wrote a new order while an unpaid one stands, and has not yet said GANTI, TAMBAH or BATAL. */
export type WaDraftStatus = "collecting" | "awaiting_choice" | "awaiting_confirm" | "placed" | "replaced" | "cancelled" | "expired";

/** What the guest last read for one line, to say which price changed. */
export interface ShownLine {
  dishId: string;
  name: string;
  qty: number;
  lineTotal: number;
}

export interface WaDraft {
  id: string;
  merchantId: string;
  storeId: string;
  /** The number we were written on; null for a draft made before part b. */
  channelId: string | null;
  peer: string;
  orderChannel: "takeaway" | "dine_in";
  customerName: string | null;
  lines: GuestItemInput[];
  shownLines: ShownLine[];
  status: WaDraftStatus;
  version: number;
  shownTotal: number | null;
  quoteHash: string | null;
  orderId: string | null;
  replacesOrderId: string | null;
  expiresAt: Date;
}

export const OPEN = ["collecting", "awaiting_choice", "awaiting_confirm"] as const;

type DraftRow = {
  id: string;
  merchant_id: string;
  store_id: string;
  channel_id: string | null;
  peer: string;
  order_channel: string;
  customer_name: string | null;
  lines: unknown;
  shown_lines: unknown;
  status: string;
  version: number;
  shown_total: string | number | null;
  quote_hash: string | null;
  order_id: string | null;
  replaces_order_id: string | null;
  expires_at: Date;
};

const toDraft = (row: DraftRow): WaDraft => ({
  id: row.id,
  merchantId: row.merchant_id,
  storeId: row.store_id,
  channelId: row.channel_id,
  peer: row.peer,
  orderChannel: row.order_channel as WaDraft["orderChannel"],
  customerName: row.customer_name,
  lines: row.lines as GuestItemInput[],
  shownLines: Array.isArray(row.shown_lines) ? (row.shown_lines as ShownLine[]) : [],
  status: row.status as WaDraftStatus,
  version: row.version,
  shownTotal: row.shown_total === null ? null : Number(row.shown_total),
  quoteHash: row.quote_hash,
  orderId: row.order_id,
  replacesOrderId: row.replaces_order_id,
  expiresAt: row.expires_at,
});

const draftColumns = ["id", "merchant_id", "store_id", "channel_id", "peer", "order_channel", "customer_name", "lines", "shown_lines", "status", "version", "shown_total", "quote_hash", "order_id", "replaces_order_id", "expires_at"] as const;

export async function loadWaDraft(db: Kysely<DB>, merchantId: string, draftId: string): Promise<WaDraft | null> {
  const row = await db.selectFrom("wa_order_drafts").select(draftColumns).where("merchant_id", "=", merchantId).where("id", "=", draftId).executeTakeFirst();
  return row ? toDraft(row as DraftRow) : null;
}

/** The guest's order not yet paid at the counter, if any: the one a new draft would replace. */
export async function findOpenWaOrder(db: Kysely<DB>, merchantId: string, storeId: string, peer: string, now: Date): Promise<string | null> {
  const row = await db
    .selectFrom("orders")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId)
    .where("source", "=", "whatsapp")
    .where("customer_phone", "=", peer)
    .where("status", "=", "placed")
    .where("payment_status", "=", "pay_at_counter")
    .where("placed_at", ">", new Date(now.getTime() - WA_OPEN_ORDER_MS))
    .orderBy("placed_at", "desc")
    .executeTakeFirst();
  return row?.id ?? null;
}

/** Closes drafts nobody wrote to for 30 minutes. Safe to run often. */
export async function expireWaDrafts(db: Kysely<DB>, now: Date): Promise<number> {
  const rows = await db.updateTable("wa_order_drafts").set({ status: "expired", updated_at: now }).where("status", "in", [...OPEN]).where("expires_at", "<=", now).returning("id").execute();
  return rows.length;
}

/** The guest's open draft at a branch, or a new empty one. One open draft per number and branch (database-enforced). */
export async function startWaDraft(
  db: Kysely<DB>,
  input: { merchantId: string; storeId: string; channelId?: string | null; peer: string; orderChannel: "takeaway" | "dine_in"; customerName: string | null },
  now: Date,
): Promise<WaDraft> {
  await db
    .updateTable("wa_order_drafts")
    .set({ status: "expired", updated_at: now })
    .where("merchant_id", "=", input.merchantId)
    .where("store_id", "=", input.storeId)
    .where("peer", "=", input.peer)
    .where("status", "in", [...OPEN])
    .where("expires_at", "<=", now)
    .execute();
  const replaces = await findOpenWaOrder(db, input.merchantId, input.storeId, input.peer, now);
  await db
    .insertInto("wa_order_drafts")
    .values({
      merchant_id: input.merchantId,
      store_id: input.storeId,
      channel_id: input.channelId ?? null,
      peer: input.peer,
      order_channel: input.orderChannel,
      customer_name: input.customerName,
      replaces_order_id: replaces,
      expires_at: new Date(now.getTime() + WA_DRAFT_TTL_MS),
      created_at: now,
      updated_at: now,
    })
    .onConflict((oc) => oc.doNothing())
    .execute();
  const row = await db
    .selectFrom("wa_order_drafts")
    .select(draftColumns)
    .where("merchant_id", "=", input.merchantId)
    .where("store_id", "=", input.storeId)
    .where("peer", "=", input.peer)
    .where("status", "in", [...OPEN])
    .executeTakeFirstOrThrow();
  return toDraft(row as DraftRow);
}

export interface DraftLineView {
  dishId: string;
  /** The dish's name from the menu, never from the guest's words. */
  name: string;
  qty: number;
  /** The names of the options chosen for it, from the menu, in the order chosen. */
  options: string[];
  /** Price before discounts, customizations included. */
  lineTotal: number;
}

/** What the guest is shown: the server's own figures for the draft right now. */
export interface DraftQuote {
  lines: DraftLineView[];
  subtotal: number;
  discountTotal: number;
  roundingAmount: number;
  grandTotal: number;
  charges: GuestQuote["charges"];
  quoteHash: string;
}

/** `details` is the server's own account of the refusal (which group, how many chosen), for the answer's wording. */
export type WaDraftRefusal = { ok: false; code: string; message: string; details?: Record<string, unknown> };

const refusal = (error: GuestOrderError): WaDraftRefusal => ({ ok: false, code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) });

async function merchantSlug(db: Kysely<DB>, merchantId: string): Promise<string> {
  return (await db.selectFrom("merchants").select("slug").where("id", "=", merchantId).executeTakeFirstOrThrow()).slug;
}

async function storeCode(db: Kysely<DB>, merchantId: string, storeId: string): Promise<string> {
  return (await db.selectFrom("stores").select("code").where("merchant_id", "=", merchantId).where("id", "=", storeId).executeTakeFirstOrThrow()).code;
}

/** A number on the merchant's CRM test list orders as a test (ADR-079, ADR-058): no report, CRM, stock or POS. */
async function isTestNumber(db: Kysely<DB>, merchantId: string, peer: string): Promise<boolean> {
  return onTestList(await loadTestList(db, merchantId), "whatsapp", peer);
}

const shownOf = (quote: DraftQuote): ShownLine[] => quote.lines.map(({ dishId, name, qty, lineTotal }) => ({ dishId, name, qty, lineTotal }));

const hashOf = (draft: Pick<WaDraft, "orderChannel" | "lines">, grandTotal: number) =>
  createHash("sha256").update(JSON.stringify({ channel: draft.orderChannel, lines: draft.lines, grandTotal })).digest("hex");

async function quoteLines(db: Kysely<DB>, draft: WaDraft, lines: GuestItemInput[], now: Date): Promise<DraftQuote> {
  const [slug, code, asTest] = await Promise.all([merchantSlug(db, draft.merchantId), storeCode(db, draft.merchantId, draft.storeId), isTestNumber(db, draft.merchantId, draft.peer)]);
  const cart = parseGuestQuoteInput({ channel: draft.orderChannel, items: lines, storeId: draft.storeId, customerPhone: draft.peer });
  const quote = await quoteGuestOrder(db, slug, { kind: "chosen", storeCode: code }, cart, now, null, null, { asTest });
  const names = new Map(
    (await db.selectFrom("dishes").select(["id", "name"]).where("merchant_id", "=", draft.merchantId).where("id", "in", [...new Set(lines.map((line) => line.dishId))]).execute()).map((row) => [row.id, row.name]),
  );
  const optionIds = (line: GuestItemInput): string[] => line.options.flatMap((option) => [option.optionId, ...optionIds({ ...line, options: option.options ?? [] })]);
  const wanted = [...new Set(lines.flatMap(optionIds))];
  const optionNames = new Map(
    wanted.length
      ? (
          await db
            .selectFrom("customization_options as o")
            .innerJoin("dishes as d", "d.id", "o.child_dish_id")
            .select(["o.id", "d.name"])
            .where("o.merchant_id", "=", draft.merchantId)
            .where("o.id", "in", wanted)
            .execute()
        ).map((row) => [row.id, row.name])
      : [],
  );
  return {
    lines: lines.map((line, index) => ({ dishId: line.dishId, name: names.get(line.dishId) ?? "", qty: line.qty, options: optionIds(line).map((id) => optionNames.get(id) ?? ""), lineTotal: quote.lineTotals[index] ?? 0 })),
    subtotal: quote.subtotal,
    discountTotal: quote.discountTotal,
    roundingAmount: quote.roundingAmount,
    grandTotal: quote.grandTotal,
    charges: quote.charges,
    quoteHash: hashOf({ orderChannel: draft.orderChannel, lines }, quote.grandTotal),
  };
}

/**
 * Sets the draft's lines from what the guest chose. The server checks them as it checks the web cart: dishes
 * and options of this branch, required choices, min and max, stock, schedule and the cart limits. A refusal
 * leaves the draft as it was. On success the draft awaits confirmation of exactly the total returned, and its
 * version rises, so an older "BENAR" no longer counts.
 */
export async function applyWaLines(db: Kysely<DB>, draft: WaDraft, lines: GuestItemInput[], now: Date): Promise<({ ok: true; draft: WaDraft; quote: DraftQuote }) | WaDraftRefusal> {
  if (!(OPEN as readonly string[]).includes(draft.status) || draft.expiresAt <= now) return { ok: false, code: "not_open", message: "Pesanan ini sudah tidak terbuka." };
  let quote: DraftQuote;
  try {
    quote = await quoteLines(db, draft, lines, now);
  } catch (error) {
    if (error instanceof GuestOrderError) return refusal(error);
    throw error;
  }
  const saved = await db
    .updateTable("wa_order_drafts")
    .set({
      lines: JSON.stringify(lines),
      status: "awaiting_confirm",
      version: sql`version + 1`,
      shown_total: quote.grandTotal,
      shown_lines: JSON.stringify(shownOf(quote)),
      quote_hash: quote.quoteHash,
      expires_at: new Date(now.getTime() + WA_DRAFT_TTL_MS),
      updated_at: now,
    })
    .where("id", "=", draft.id)
    .where("merchant_id", "=", draft.merchantId)
    .where("version", "=", draft.version)
    .where("status", "in", [...OPEN])
    .returning(draftColumns)
    .executeTakeFirst();
  if (!saved) return { ok: false, code: "stale", message: "Pesanan berubah di waktu yang sama. Coba lagi." };
  return { ok: true, draft: toDraft(saved as DraftRow), quote };
}

/** A line whose price per unit is not what the guest read; the figures are per unit, rupiah. */
export interface PriceChange {
  name: string;
  was: number;
  now: number;
}

/** The lines whose unit price moved between what the guest read and the quote of now. */
function priceChanges(was: readonly ShownLine[], now: DraftQuote): PriceChange[] {
  const changes: PriceChange[] = [];
  now.lines.forEach((line, index) => {
    const before = was[index];
    if (!before || before.dishId !== line.dishId || before.qty !== line.qty || line.qty === 0) return;
    if (before.lineTotal !== line.lineTotal) changes.push({ name: line.name, was: Math.trunc(before.lineTotal / line.qty), now: Math.trunc(line.lineTotal / line.qty) });
  });
  return changes;
}

export type ConfirmResult =
  | { ok: true; order: PlacedGuestOrder; created: boolean; replacedOrderId: string | null; previousKept: boolean }
  | { ok: false; code: "price_changed"; previousTotal: number; quote: DraftQuote; draft: WaDraft; changes: PriceChange[] }
  | { ok: false; code: "previous_paid"; draft: WaDraft }
  | WaDraftRefusal;

/** Re-reads the price and moves the draft to a new version the guest must confirm again. */
async function requote(db: Kysely<DB>, draft: WaDraft, now: Date, clearReplaces: boolean): Promise<{ draft: WaDraft; quote: DraftQuote }> {
  const quote = await quoteLines(db, draft, draft.lines, now);
  const saved = await db
    .updateTable("wa_order_drafts")
    .set({
      version: sql`version + 1`,
      shown_total: quote.grandTotal,
      shown_lines: JSON.stringify(shownOf(quote)),
      quote_hash: quote.quoteHash,
      ...(clearReplaces ? { replaces_order_id: null } : {}),
      expires_at: new Date(now.getTime() + WA_DRAFT_TTL_MS),
      updated_at: now,
    })
    .where("id", "=", draft.id)
    .where("merchant_id", "=", draft.merchantId)
    .returning(draftColumns)
    .executeTakeFirstOrThrow();
  return { draft: toDraft(saved as DraftRow), quote };
}

/**
 * "BENAR": places the order the guest read, once. It counts only for the draft's current version. Price and
 * availability are read again here and again inside placeGuestOrder; a different total places nothing and
 * asks again. The idempotency key `wa:<draft>:<version>` makes a repeated or simultaneous "BENAR" one order.
 * The order is always paid at the counter; it reaches the POS only when Counter has it paid in full.
 */
export async function confirmWaDraft(db: Kysely<DB>, input: { merchantId: string; draftId: string; version: number; robotArmAssignmentId?: string | null; viaRobot?: boolean }, now: Date): Promise<ConfirmResult> {
  const draft = await loadWaDraft(db, input.merchantId, input.draftId);
  if (!draft) return { ok: false, code: "not_found", message: "Pesanan tidak ditemukan." };
  const key = `wa:${draft.id}:${input.version}`;
  const slug = await merchantSlug(db, draft.merchantId);
  const entry = { kind: "chosen", storeCode: await storeCode(db, draft.merchantId, draft.storeId) } as const;
  const asTest = await isTestNumber(db, draft.merchantId, draft.peer);

  if (draft.status === "placed") {
    // A repeat of the confirmation that already went through gets that order back, never a second one.
    if (draft.version !== input.version) return { ok: false, code: "stale", message: "Pesanan sudah berubah. Baca ringkasan terbaru dulu." };
    const again = await place(db, slug, entry, draft, key, asTest, now, input.robotArmAssignmentId, input.viaRobot);
    return { ok: true, order: again.order, created: false, replacedOrderId: null, previousKept: false };
  }
  if (draft.status !== "awaiting_confirm" || draft.shownTotal === null) return { ok: false, code: "not_open", message: "Tidak ada pesanan yang menunggu konfirmasi." };
  if (draft.version !== input.version) return { ok: false, code: "stale", message: "Pesanan sudah berubah. Baca ringkasan terbaru dulu." };
  if (draft.expiresAt <= now) {
    await db.updateTable("wa_order_drafts").set({ status: "expired", updated_at: now }).where("id", "=", draft.id).where("status", "=", "awaiting_confirm").execute();
    return { ok: false, code: "expired", message: "Pesanan sudah kedaluwarsa. Susun lagi." };
  }

  // The order this one replaces must still be unpaid; otherwise nothing is replaced and the guest confirms again.
  if (draft.replacesOrderId && !(await isCancellableUnpaid(db, draft.merchantId, draft.replacesOrderId))) {
    const next = await requote(db, draft, now, true).catch(() => null);
    return { ok: false, code: "previous_paid", draft: next?.draft ?? draft };
  }

  try {
    const quote = await quoteLines(db, draft, draft.lines, now);
    if (quote.grandTotal !== draft.shownTotal) throw new GuestOrderError("price_changed", "Harga berubah.");
    const placed = await place(db, slug, entry, draft, key, asTest, now, input.robotArmAssignmentId, input.viaRobot);
    await db
      .updateTable("wa_order_drafts")
      .set({ status: "placed", order_id: placed.order.id, updated_at: now })
      .where("id", "=", draft.id)
      .where("merchant_id", "=", draft.merchantId)
      .where("status", "=", "awaiting_confirm")
      .where("version", "=", input.version)
      .execute();
    let replacedOrderId: string | null = null;
    let previousKept = false;
    if (draft.replacesOrderId && placed.created) {
      if (await cancelUnpaidWaOrder(db, draft.merchantId, draft.replacesOrderId, now, "Diganti tamu lewat WhatsApp")) replacedOrderId = draft.replacesOrderId;
      else previousKept = true;
    }
    return { ok: true, order: placed.order, created: placed.created, replacedOrderId, previousKept };
  } catch (error) {
    if (!(error instanceof GuestOrderError)) throw error;
    if (error.code !== "price_changed") return refusal(error);
    try {
      const next = await requote(db, draft, now, false);
      return { ok: false, code: "price_changed", previousTotal: draft.shownTotal, quote: next.quote, draft: next.draft, changes: priceChanges(draft.shownLines, next.quote) };
    } catch (again) {
      if (again instanceof GuestOrderError) return refusal(again);
      throw again;
    }
  }
}

async function place(db: Kysely<DB>, slug: string, entry: { kind: "chosen"; storeCode: string }, draft: WaDraft, key: string, asTest: boolean, now: Date, robotArmAssignmentId?: string | null, viaRobot?: boolean) {
  const input: GuestOrderInput = {
    idempotencyKey: key,
    channel: draft.orderChannel,
    items: draft.lines,
    customerName: draft.customerName,
    buzzerNumber: null,
    customerPhone: draft.peer,
    notes: null,
    expectedGrandTotal: draft.shownTotal ?? 0,
    voucherCode: null,
    paymentChannel: null,
    formAnswers: {},
    storeId: draft.storeId,
    scheduledFor: null,
    robotArmAssignmentId,
    viaRobot,
  };
  return placeGuestOrder(db, slug, entry, input, now, { whatsapp: { asTest } });
}

/** An order from WhatsApp that Counter has recorded nothing against and the kitchen does not have. */
async function isCancellableUnpaid(db: Kysely<DB>, merchantId: string, orderId: string): Promise<boolean> {
  const order = await db
    .selectFrom("orders")
    .select(["id"])
    .where("merchant_id", "=", merchantId)
    .where("id", "=", orderId)
    .where("source", "=", "whatsapp")
    .where("status", "=", "placed")
    .where("payment_status", "=", "pay_at_counter")
    .where("kitchen_awaits_payment", "=", true)
    .where((eb) => eb.not(eb.exists(eb.selectFrom("payments").select(sql.lit(1).as("one")).whereRef("payments.order_id", "=", "orders.id"))))
    .executeTakeFirst();
  return Boolean(order);
}

/**
 * Cancels an order from WhatsApp that is still unpaid at the counter: nothing paid, nothing recorded, the
 * kitchen and stock waiting for payment. One conditional update decides, so an order Counter has just taken
 * money for is left alone and the caller says so. Returns whether it was cancelled.
 */
export async function cancelUnpaidWaOrder(db: Kysely<DB>, merchantId: string, orderId: string, now: Date, reason = "Dibatalkan tamu lewat WhatsApp"): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const locked = await trx.selectFrom("orders").select("id").where("merchant_id", "=", merchantId).where("id", "=", orderId).forUpdate().executeTakeFirst();
    if (!locked || !(await isCancellableUnpaid(trx, merchantId, orderId))) return false;
    await trx
      .updateTable("orders")
      .set({ status: "cancelled", cancelled_at: now, cancel_reason: reason, payment_status: "unpaid" })
      .where("merchant_id", "=", merchantId)
      .where("id", "=", orderId)
      .execute();
    await trx.insertInto("order_status_history").values({ order_id: orderId, from_status: "placed", to_status: "cancelled", actor_type: "customer", note: reason, created_at: now }).execute();
    return true;
  });
}

/** The guest's open draft at a branch, if one is still within its time. */
export async function findOpenWaDraft(db: Kysely<DB>, merchantId: string, storeId: string, peer: string, now: Date): Promise<WaDraft | null> {
  const row = await db
    .selectFrom("wa_order_drafts")
    .select(draftColumns)
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId)
    .where("peer", "=", peer)
    .where("status", "in", [...OPEN])
    .where("expires_at", ">", now)
    .executeTakeFirst();
  return row ? toDraft(row as DraftRow) : null;
}

/** Sets what the guest said about the order before the lines: how it is taken, and the name on it. */
export async function updateWaDraft(db: Kysely<DB>, draft: WaDraft, patch: { orderChannel?: "takeaway" | "dine_in"; customerName?: string }, now: Date): Promise<WaDraft> {
  const saved = await db
    .updateTable("wa_order_drafts")
    .set({
      ...(patch.orderChannel ? { order_channel: patch.orderChannel } : {}),
      ...(patch.customerName ? { customer_name: patch.customerName } : {}),
      expires_at: new Date(now.getTime() + WA_DRAFT_TTL_MS),
      updated_at: now,
    })
    .where("id", "=", draft.id)
    .where("merchant_id", "=", draft.merchantId)
    .where("status", "in", [...OPEN])
    .returning(draftColumns)
    .executeTakeFirst();
  return saved ? toDraft(saved as DraftRow) : draft;
}

/**
 * Keeps lines the guest wrote while an unpaid order stands, after the same checks as `applyWaLines`, and waits
 * for GANTI, TAMBAH or BATAL. Nothing is quoted to the guest and the version rises, so no older "BENAR" counts.
 */
export async function holdWaLines(db: Kysely<DB>, draft: WaDraft, lines: GuestItemInput[], now: Date): Promise<({ ok: true; draft: WaDraft }) | WaDraftRefusal> {
  try {
    await quoteLines(db, draft, lines, now);
  } catch (error) {
    if (error instanceof GuestOrderError) return refusal(error);
    throw error;
  }
  const saved = await db
    .updateTable("wa_order_drafts")
    .set({ lines: JSON.stringify(lines), status: "awaiting_choice", version: sql`version + 1`, shown_total: null, shown_lines: null, quote_hash: null, expires_at: new Date(now.getTime() + WA_DRAFT_TTL_MS), updated_at: now })
    .where("id", "=", draft.id)
    .where("merchant_id", "=", draft.merchantId)
    .where("status", "in", [...OPEN])
    .returning(draftColumns)
    .executeTakeFirst();
  return saved ? { ok: true, draft: toDraft(saved as DraftRow) } : { ok: false, code: "not_open", message: "Pesanan ini sudah tidak terbuka." };
}

/** Closes a draft without an order: the guest said BATAL, or the order it was for is gone. */
export async function discardWaDraft(db: Kysely<DB>, draft: WaDraft, now: Date): Promise<void> {
  await db.updateTable("wa_order_drafts").set({ status: "cancelled", updated_at: now }).where("id", "=", draft.id).where("merchant_id", "=", draft.merchantId).where("status", "in", [...OPEN]).execute();
}

/** An order's lines as the cart that made them: for TAMBAH, which adds to what the guest already ordered. */
export async function orderLinesOf(db: Kysely<DB>, merchantId: string, orderId: string): Promise<GuestItemInput[]> {
  const rows = await db
    .selectFrom("order_items as i")
    .innerJoin("orders as o", "o.id", "i.order_id")
    .select(["i.id", "i.parent_order_item_id", "i.dish_id", "i.customization_option_id", "i.qty", "i.note", "i.sort_order"])
    .where("o.merchant_id", "=", merchantId)
    .where("o.id", "=", orderId)
    .orderBy("i.depth")
    .orderBy("i.sort_order")
    .execute();
  const qtyOf = new Map(rows.map((row) => [row.id, row.qty]));
  type Selection = NonNullable<GuestItemInput["options"]>[number];
  const selections = new Map<string, Selection[]>();
  const optionsOf = (id: string) => selections.get(id) ?? [];
  const build = (row: (typeof rows)[number], parentQty: number): Selection => ({ optionId: row.customization_option_id!, qty: Math.max(1, Math.trunc(row.qty / parentQty)), options: [] });
  const nodes = new Map<string, Selection>();
  for (const row of rows) {
    if (!row.parent_order_item_id || !row.customization_option_id) continue;
    const node = build(row, qtyOf.get(row.parent_order_item_id) ?? 1);
    nodes.set(row.id, node);
    const parentNode = nodes.get(row.parent_order_item_id);
    if (parentNode) parentNode.options = [...(parentNode.options ?? []), node];
    else selections.set(row.parent_order_item_id, [...optionsOf(row.parent_order_item_id), node]);
  }
  return rows.filter((row) => !row.parent_order_item_id).map((row) => ({ dishId: row.dish_id, qty: row.qty, note: row.note, options: optionsOf(row.id) }));
}

/**
 * Sets the lines of an open draft without quoting them, and puts it back to collecting: for GANTI (no lines)
 * and TAMBAH (the lines of the order being added to). The next message the guest writes is checked as
 * any other. The version rises, so no older "BENAR" counts.
 */
export async function seedWaLines(db: Kysely<DB>, draft: WaDraft, lines: GuestItemInput[], now: Date): Promise<WaDraft> {
  const saved = await db
    .updateTable("wa_order_drafts")
    .set({ lines: JSON.stringify(lines), status: "collecting", version: sql`version + 1`, shown_total: null, shown_lines: null, quote_hash: null, expires_at: new Date(now.getTime() + WA_DRAFT_TTL_MS), updated_at: now })
    .where("id", "=", draft.id)
    .where("merchant_id", "=", draft.merchantId)
    .where("status", "in", [...OPEN])
    .returning(draftColumns)
    .executeTakeFirst();
  return saved ? toDraft(saved as DraftRow) : draft;
}
