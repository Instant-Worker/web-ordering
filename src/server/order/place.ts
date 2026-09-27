import "server-only";
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import { normalizePhone } from "@/lib/contact";
import { retryOnDeadlock } from "@/server/db/retry";
import type { DB } from "@/server/db/types";
import { loadCatalog, type Catalog } from "@/server/counter/catalog";
import { businessDate, loadStoreRuntime } from "@/server/counter/context";
import { CounterError } from "@/server/counter/errors";
import { int, uuid } from "@/server/counter/input";
import { queueKitchenTicketsForOrder } from "@/server/counter/printing";
import { buildOrderLines, nextOrderNumber, type ItemInput, type OptionInput, type OrderLine } from "@/server/counter/orders";
import { consumeRate } from "@/server/limits";
import { loadStoreSchedules } from "@/server/menu/highlights";
import { enqueueOrderPush } from "@/server/pos/jobs";
import { computeOrderTotals, type AppliedCharge, type OrderTotals } from "@/server/pricing/order-pricing";
import { loadStorePricing } from "@/server/pricing/store-pricing";
import { storeOrderingState } from "@/server/stores/availability";
import { getStoreChannels, type PaymentTiming } from "@/server/stores/config";
import { localClock, rangesContain } from "@/server/stores/hours";
import { resolveEntry, type EntryRequest, type GuestChannel, type ResolvedEntry } from "./menu";

/*
 * Orders guests place from Servana Order (a table QR, a takeaway link or the plain menu link). The
 * server decides the store, table and channel from the link the guest scanned, never from the body;
 * re-checks every dish, customization and price against the menu in the database; prices the order
 * with the store's charge rules; and saves it once per idempotency key.
 *
 * Only stores whose channel is paid at the counter (or on the table's open bill) take real orders
 * here: those go to the kitchen at once (CLAUDE.md, `pay_at_counter`). A channel paid online waits for
 * the payment gateway, which is not connected yet, so such an order is refused rather than sent to the
 * kitchen unpaid.
 */

export type GuestOrderErrorCode =
  | "invalid_input"
  | "not_found"
  | "view_only"
  | "closed"
  | "paused"
  | "channel_unavailable"
  | "table_unavailable"
  | "online_payment_unavailable"
  | "unavailable"
  | "invalid_choice"
  | "below_minimum"
  | "price_changed"
  | "rate_limited";

const STATUS: Record<GuestOrderErrorCode, number> = {
  invalid_input: 400,
  not_found: 404,
  view_only: 409,
  closed: 409,
  paused: 409,
  channel_unavailable: 409,
  table_unavailable: 409,
  online_payment_unavailable: 409,
  unavailable: 409,
  invalid_choice: 422,
  below_minimum: 422,
  price_changed: 409,
  rate_limited: 429,
};

/** A reason the order was not placed, with a stable code the guest page turns into its own words. */
export class GuestOrderError extends Error {
  constructor(
    readonly code: GuestOrderErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "GuestOrderError";
  }

  get status(): number {
    return STATUS[this.code];
  }
}

export interface GuestOptionInput {
  optionId: string;
  qty: number;
  options: GuestOptionInput[];
}

export interface GuestItemInput {
  dishId: string;
  qty: number;
  note: string | null;
  options: GuestOptionInput[];
}

export interface GuestOrderInput {
  /** One per checkout attempt, made by the guest's browser; a repeat returns the same order. */
  idempotencyKey: string;
  channel: GuestChannel;
  items: GuestItemInput[];
  customerName: string | null;
  /** E.164, when the guest gave a number to collect points with (CRM finds the member by it). */
  customerPhone: string | null;
  notes: string | null;
  /** The total the guest saw; a different server total is refused so nobody is charged a surprise. */
  expectedGrandTotal: number;
}

export const GUEST_LIMITS = { items: 40, qty: 50, optionQty: 10, depth: 4, note: 140, name: 40, phone: 20, orderNote: 200 } as const;

const invalid = (message: string, field: string) => new GuestOrderError("invalid_input", message, { field });

function asArray(value: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(value)) throw invalid(`${field} harus daftar.`, field);
  if (value.length > max) throw invalid(`${field} paling banyak ${max}.`, field);
  return value;
}

function optionalText(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalid(`${field} harus teks.`, field);
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) throw invalid(`${field} maksimal ${max} karakter.`, field);
  return text;
}

function optionalPhone(value: unknown): string | null {
  const text = optionalText(value, "customerPhone", GUEST_LIMITS.phone);
  if (text === null) return null;
  const phone = normalizePhone(text);
  if (!phone) throw invalid("Nomor HP tidak valid.", "customerPhone");
  return phone;
}

/** Runs one of Counter's parsers and reports its failure as a guest input error. */
function parse<T>(parser: (value: unknown, path: string) => T, value: unknown, field: string): T {
  try {
    return parser(value, field);
  } catch (error) {
    if (error instanceof CounterError) throw invalid(error.message, field);
    throw error;
  }
}

function parseOptions(value: unknown, field: string, depth: number): GuestOptionInput[] {
  if (value === undefined) return [];
  if (depth > GUEST_LIMITS.depth) throw invalid("Pilihan terlalu bertingkat.", field);
  return asArray(value, field, 30).map((raw, index) => {
    const path = `${field}[${index}]`;
    if (typeof raw !== "object" || raw === null) throw invalid(`${path} tidak valid.`, path);
    const option = raw as Record<string, unknown>;
    return {
      optionId: parse(uuid, option.optionId, `${path}.optionId`),
      qty: option.qty === undefined ? 1 : parse(int({ min: 1, max: GUEST_LIMITS.optionQty }), option.qty, `${path}.qty`),
      options: parseOptions(option.options, `${path}.options`, depth + 1),
    };
  });
}

/** The cart as the checkout page sends it to see the server's total before placing the order. */
export type GuestQuoteInput = Pick<GuestOrderInput, "channel" | "items">;

/** Checks the request body's shape and sizes. Whether the dishes and choices are valid is decided later, against the menu. */
export function parseGuestQuoteInput(body: unknown): GuestQuoteInput {
  const { channel, items } = parseCart(body);
  return { channel, items };
}

export function parseGuestOrderInput(body: unknown): GuestOrderInput {
  const { raw, channel, items } = parseCart(body);
  return {
    idempotencyKey: parse(uuid, raw.idempotencyKey, "idempotencyKey"),
    channel,
    items,
    customerName: optionalText(raw.customerName, "customerName", GUEST_LIMITS.name),
    customerPhone: optionalPhone(raw.customerPhone),
    notes: optionalText(raw.notes, "notes", GUEST_LIMITS.orderNote),
    expectedGrandTotal: parse(int({ min: 0 }), raw.expectedGrandTotal, "expectedGrandTotal"),
  };
}

function parseCart(body: unknown): { raw: Record<string, unknown>; channel: GuestChannel; items: GuestItemInput[] } {
  if (typeof body !== "object" || body === null) throw invalid("Isi permintaan tidak valid.", "body");
  const raw = body as Record<string, unknown>;
  const channel = raw.channel;
  if (channel !== "dine_in" && channel !== "takeaway") throw invalid("Pilih makan di tempat atau dibawa pulang.", "channel");
  const items = asArray(raw.items, "items", GUEST_LIMITS.items).map((value, index) => {
    const path = `items[${index}]`;
    if (typeof value !== "object" || value === null) throw invalid(`${path} tidak valid.`, path);
    const item = value as Record<string, unknown>;
    return {
      dishId: parse(uuid, item.dishId, `${path}.dishId`),
      qty: parse(int({ min: 1, max: GUEST_LIMITS.qty }), item.qty, `${path}.qty`),
      note: optionalText(item.note, `${path}.note`, GUEST_LIMITS.note),
      options: parseOptions(item.options, `${path}.options`, 1),
    };
  });
  if (!items.length) throw invalid("Keranjang masih kosong.", "items");
  return { raw, channel, items };
}

/** The guest's items with a server-made id on every line, as Counter's line builder takes them. */
function withLineIds(items: readonly GuestItemInput[]): ItemInput[] {
  const options = (list: readonly GuestOptionInput[]): OptionInput[] =>
    list.map((option) => ({ id: randomUUID(), optionId: option.optionId, qty: option.qty, options: options(option.options) }));
  return items.map((item) => ({ id: randomUUID(), dishId: item.dishId, qty: item.qty, note: item.note ?? undefined, options: options(item.options) }));
}

/** Top-level dishes must be on the guest menu right now: in a category that is on schedule, and on their own schedule. */
async function checkSchedules(db: Kysely<DB>, catalog: Catalog, lines: readonly OrderLine[], timezone: string, now: Date) {
  const schedules = await loadStoreSchedules(db, catalog.merchantId, catalog.storeId);
  const clock = localClock(now, timezone);
  const onSchedule = (ranges: Parameters<typeof rangesContain>[0] | undefined) => !ranges?.length || rangesContain(ranges, clock);
  for (const line of lines.filter((l) => l.depth === 0)) {
    const dish = catalog.dishes.get(line.dishId);
    const listed = dish?.categoryIds.some((categoryId) => onSchedule(schedules.categories.get(categoryId)));
    if (!dish || !listed || !onSchedule(schedules.dishes.get(dish.id))) {
      throw new GuestOrderError("unavailable", `${line.name} sedang tidak tersedia.`, { dishId: line.dishId });
    }
  }
}

/** How many of each stock-tracked dish the order takes. */
function stockNeeded(lines: readonly OrderLine[], catalog: Catalog): Map<string, number> {
  const needed = new Map<string, number>();
  for (const line of lines) {
    if (catalog.dishes.get(line.dishId)?.trackStock) needed.set(line.dishId, (needed.get(line.dishId) ?? 0) + line.qty);
  }
  return needed;
}

function checkStock(needed: ReadonlyMap<string, number>, stock: ReadonlyMap<string, { onHand: number; autoSoldOut: boolean }>, catalog: Catalog) {
  for (const [dishId, qty] of needed) {
    const row = stock.get(dishId);
    const onHand = row?.onHand ?? 0;
    if ((row?.autoSoldOut ?? true) && onHand < qty) {
      const name = catalog.dishes.get(dishId)?.name ?? "Menu";
      throw new GuestOrderError("unavailable", onHand > 0 ? `Stok ${name} tinggal ${onHand}.` : `${name} sudah habis.`, { dishId, onHand });
    }
  }
}

/** One `sale` stock movement per sold line that tracks stock; refused when an auto-sold-out dish would go below zero. */
async function recordGuestSaleStock(trx: Transaction<DB>, storeId: string, lines: readonly OrderLine[], catalog: Catalog) {
  const tracked = lines.filter((line) => catalog.dishes.get(line.dishId)?.trackStock);
  if (!tracked.length) return;
  const needed = stockNeeded(lines, catalog);
  // Locked, so two guests cannot both take the last croissant.
  const stock = await trx
    .selectFrom("store_stock")
    .select(["dish_id", "qty_on_hand", "auto_sold_out"])
    .where("store_id", "=", storeId)
    .where("dish_id", "in", [...needed.keys()])
    .forUpdate()
    .execute();
  checkStock(needed, new Map(stock.map((row) => [row.dish_id, { onHand: Number(row.qty_on_hand), autoSoldOut: row.auto_sold_out }])), catalog);
  await trx
    .insertInto("stock_movements")
    .values(tracked.map((line) => ({ store_id: storeId, dish_id: line.dishId, type: "sale", qty: String(-line.qty), order_item_id: line.id })))
    .execute();
}

/** The table's open bill, opened by this QR order when there is none. One open bill per table is kept by a lock. */
async function openTableSession(trx: Transaction<DB>, storeId: string, tableId: string): Promise<string> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`table:${tableId}`}, 0))`.execute(trx);
  const open = await trx
    .selectFrom("table_sessions")
    .select(["id", "status"])
    .where("table_id", "=", tableId)
    .where("store_id", "=", storeId)
    .where("status", "in", ["open", "bill_requested"])
    // Waits for a payment settling this bill; a bill it closed no longer matches, so a new one opens.
    .forUpdate()
    .executeTakeFirst();
  if (open) {
    // Another round after the bill was asked for reopens the bill, as on Counter.
    if (open.status === "bill_requested") await trx.updateTable("table_sessions").set({ status: "open" }).where("id", "=", open.id).execute();
    return open.id;
  }
  const created = await trx
    .insertInto("table_sessions")
    .values({ store_id: storeId, table_id: tableId, opened_via: "qr" })
    .returning("id")
    .executeTakeFirstOrThrow();
  return created.id;
}

async function recomputeTableSession(trx: Transaction<DB>, sessionId: string) {
  await sql`
    UPDATE table_sessions ts SET
      subtotal = t.subtotal, discount_total = t.discount_total, charge_total = t.charge_total, grand_total = t.grand_total
    FROM (
      SELECT coalesce(sum(subtotal), 0) AS subtotal, coalesce(sum(discount_total), 0) AS discount_total,
             coalesce(sum(charge_total), 0) AS charge_total, coalesce(sum(grand_total), 0) AS grand_total
        FROM orders WHERE table_session_id = ${sessionId} AND status <> 'cancelled'
    ) t
    WHERE ts.id = ${sessionId}`.execute(trx);
}

async function insertCharges(trx: Transaction<DB>, orderId: string, charges: readonly AppliedCharge[]) {
  if (!charges.length) return;
  await trx
    .insertInto("order_charges")
    .values(
      charges.map((charge) => ({
        order_id: orderId,
        charge_rule_id: charge.ruleId,
        type: charge.type,
        name: charge.name,
        sequence: charge.sequence,
        base: charge.base,
        rate: charge.rate,
        base_amount: charge.baseAmount,
        amount: charge.amount,
        is_inclusive: charge.isInclusive,
        code: charge.code,
        fixed_amount: charge.fixedAmount,
        exempt_tax_category_ids: charge.exemptTaxCategoryIds ? [...charge.exemptTaxCategoryIds] : null,
        rounding: charge.rounding,
      })),
    )
    .execute();
}

export interface PlacedGuestOrder {
  id: string;
  orderNo: string;
  queueNumber: string | null;
  channel: string;
  tableCode: string | null;
  status: string;
  paymentStatus: string;
  subtotal: number;
  chargeTotal: number;
  roundingAmount: number;
  grandTotal: number;
  charges: { name: string; amount: number; isInclusive: boolean }[];
  items: { name: string; qty: number; lineTotal: number; options: string[]; note: string | null }[];
  placedAt: Date;
}

/** What the guest sees about an order: numbers, status, totals and lines. Nothing about staff or devices. */
export async function getGuestOrder(db: Kysely<DB>, merchantId: string, orderId: string): Promise<PlacedGuestOrder | null> {
  const order = await db
    .selectFrom("orders as o")
    .leftJoin("dining_tables as t", "t.id", "o.table_id")
    .select([
      "o.id",
      "o.order_no",
      "o.queue_number",
      "o.channel",
      "t.code as table_code",
      "o.status",
      "o.payment_status",
      "o.subtotal",
      "o.charge_total",
      "o.rounding_amount",
      "o.grand_total",
      "o.placed_at",
    ])
    .where("o.id", "=", orderId)
    .where("o.merchant_id", "=", merchantId)
    .where("o.source", "in", ["web", "qr_table"])
    .executeTakeFirst();
  if (!order) return null;
  const [items, charges] = await Promise.all([
    db
      .selectFrom("order_items")
      .select(["id", "parent_order_item_id", "depth", "name_snapshot", "qty", "line_total", "note", "voided_at"])
      .where("order_id", "=", orderId)
      .orderBy("depth")
      .orderBy("sort_order")
      .execute(),
    db.selectFrom("order_charges").select(["name", "amount", "is_inclusive", "sequence"]).where("order_id", "=", orderId).orderBy("sequence").execute(),
  ]);
  const live = items.filter((item) => !item.voided_at);
  // Customizations are listed under their top-level dish, deeper levels included.
  const topOf = new Map<string, string>();
  for (const item of live) topOf.set(item.id, item.parent_order_item_id ? (topOf.get(item.parent_order_item_id) ?? item.parent_order_item_id) : item.id);
  return {
    id: order.id,
    orderNo: order.order_no,
    queueNumber: order.queue_number,
    channel: order.channel,
    tableCode: order.table_code,
    status: order.status,
    paymentStatus: order.payment_status,
    subtotal: Number(order.subtotal),
    chargeTotal: Number(order.charge_total),
    roundingAmount: Number(order.rounding_amount),
    grandTotal: Number(order.grand_total),
    charges: charges.map((c) => ({ name: c.name, amount: Number(c.amount), isInclusive: c.is_inclusive })),
    items: live
      .filter((item) => item.depth === 0)
      .map((item) => {
        const options = live.filter((o) => o.depth > 0 && topOf.get(o.id) === item.id);
        return {
          name: item.name_snapshot,
          qty: item.qty,
          lineTotal: Number(item.line_total) + options.reduce((sum, o) => sum + Number(o.line_total), 0),
          options: options.map((o) => o.name_snapshot),
          note: item.note,
        };
      }),
    placedAt: order.placed_at,
  };
}

async function existingOrder(db: Kysely<DB>, storeId: string, idempotencyKey: string) {
  return db.selectFrom("orders").select("id").where("store_id", "=", storeId).where("idempotency_key", "=", idempotencyKey).executeTakeFirst();
}

export interface PlaceGuestOrderResult {
  order: PlacedGuestOrder;
  /** False when the idempotency key was seen before and the earlier order came back. */
  created: boolean;
}

/** The server's price for a cart: what checkout shows before the guest sends the order. */
export interface GuestQuote {
  subtotal: number;
  charges: { name: string; amount: number; isInclusive: boolean }[];
  roundingAmount: number;
  grandTotal: number;
  /** How this order is paid: at the counter, or on the table's open bill. */
  payment: "counter" | "bill";
  minOrderAmount: number;
}

async function findMerchant(db: Kysely<DB>, merchantSlug: string) {
  const merchant = await db
    .selectFrom("merchants")
    .select("id")
    .where("slug", "=", merchantSlug)
    .where("status", "=", "active")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!merchant) throw new GuestOrderError("not_found", "Merchant tidak ditemukan.");
  return merchant;
}

async function findEntry(db: Kysely<DB>, merchantId: string, entryRequest: EntryRequest) {
  const entry = await resolveEntry(db, merchantId, entryRequest);
  if (!entry) throw new GuestOrderError("not_found", "Toko tidak ditemukan.");
  // A table QR that was rotated or switched off falls back to the plain menu link, which must not silently drop the table.
  if (entryRequest.kind === "table" && !entry.table) {
    throw new GuestOrderError("table_unavailable", "QR meja ini sudah tidak aktif. Minta QR baru ke kasir.");
  }
  return entry;
}

/**
 * Everything checked before an order may be saved: the store takes orders now, the channel is on and
 * paid at the counter or on the bill, every dish and customization is valid and on the menu, and the
 * total is priced with the store's own rules.
 */
async function prepareGuestOrder(db: Kysely<DB>, merchantId: string, entry: ResolvedEntry, cart: GuestQuoteInput, now: Date) {
  const storeId = entry.storeId;
  if (!entry.channels.includes(cart.channel)) {
    throw new GuestOrderError("channel_unavailable", "Cara pesan ini tidak tersedia di toko ini.", { channel: cart.channel });
  }
  const [ordering, channels, runtime, store] = await Promise.all([
    storeOrderingState(db, storeId, now),
    getStoreChannels(db, storeId),
    loadStoreRuntime(db, storeId),
    db.selectFrom("stores").select("timezone").where("id", "=", storeId).executeTakeFirstOrThrow(),
  ]);
  if (ordering.mode === "view_only") throw new GuestOrderError("view_only", "Menu ini hanya untuk dilihat. Pesan langsung ke kasir.");
  if (!ordering.open) {
    throw ordering.reason === "paused"
      ? new GuestOrderError("paused", "Toko sedang tidak menerima pesanan online.")
      : new GuestOrderError("closed", "Toko sedang tutup.", { reason: ordering.reason });
  }
  const channel = channels.find((c) => c.channel === cart.channel);
  if (!channel?.isEnabled) throw new GuestOrderError("channel_unavailable", "Cara pesan ini tidak tersedia di toko ini.", { channel: cart.channel });
  const timing: PaymentTiming = channel.paymentTiming;
  if (timing === "pay_per_order") {
    throw new GuestOrderError("online_payment_unavailable", "Pembayaran online belum tersedia di toko ini.");
  }
  // An open bill belongs to a table; without one the guest pays at the counter.
  const onBill = timing === "open_bill" && entry.table !== null;

  const catalog = await loadCatalog(db, merchantId, storeId);
  let lines: OrderLine[];
  try {
    lines = buildOrderLines(catalog, cart.channel, withLineIds(cart.items), {
      offline: false,
      maxDepth: runtime.maxModifierDepth,
      allowNotes: runtime.allowItemNotes,
    });
  } catch (error) {
    if (error instanceof CounterError) {
      throw new GuestOrderError(error.code === "unavailable" ? "unavailable" : "invalid_choice", error.message, error.details);
    }
    throw error;
  }
  await checkSchedules(db, catalog, lines, store.timezone, now);
  // Checked again under a lock when the order is saved; this tells the guest before they send it.
  checkStock(
    stockNeeded(lines, catalog),
    new Map([...catalog.dishes.values()].map((d) => [d.id, { onHand: d.qtyOnHand ?? 0, autoSoldOut: d.autoSoldOut }])),
    catalog,
  );

  const pricing = await loadStorePricing(db, merchantId, storeId, cart.channel);
  const totals: OrderTotals = computeOrderTotals({
    lines: lines.map((line) => ({ lineTotal: line.lineTotal, taxCategoryId: line.taxCategoryId })),
    discount: 0,
    rules: pricing.rules,
    rounding: pricing.rounding,
  });
  const quote: GuestQuote = {
    subtotal: totals.subtotal,
    charges: totals.charges.map((c) => ({ name: c.name, amount: c.amount, isInclusive: c.isInclusive })),
    roundingAmount: totals.roundingAmount,
    grandTotal: totals.grandTotal,
    payment: onBill ? "bill" : "counter",
    minOrderAmount: channel.minOrderAmount,
  };
  if (totals.subtotal < channel.minOrderAmount) {
    throw new GuestOrderError("below_minimum", `Minimal pesanan Rp${channel.minOrderAmount.toLocaleString("id-ID")}.`, { ...quote });
  }
  return { catalog, runtime, lines, totals, quote, onBill };
}

/** The server's total for a cart, with the same checks as placing it. Saves nothing. */
export async function quoteGuestOrder(
  db: Kysely<DB>,
  merchantSlug: string,
  entryRequest: EntryRequest,
  cart: GuestQuoteInput,
  now: Date = new Date(),
): Promise<GuestQuote> {
  const merchant = await findMerchant(db, merchantSlug);
  const entry = await findEntry(db, merchant.id, entryRequest);
  return (await prepareGuestOrder(db, merchant.id, entry, cart, now)).quote;
}

/**
 * Places a guest order. `entryRequest` is the link the guest scanned (from the entry cookie). The
 * order is saved in one transaction; kitchen tickets are queued after it commits, once per new order.
 */
export async function placeGuestOrder(
  db: Kysely<DB>,
  merchantSlug: string,
  entryRequest: EntryRequest,
  input: GuestOrderInput,
  now: Date = new Date(),
): Promise<PlaceGuestOrderResult> {
  const merchant = await findMerchant(db, merchantSlug);
  const entry = await findEntry(db, merchant.id, entryRequest);
  const storeId = entry.storeId;

  // A repeat of a checkout that already went through returns that order, whatever changed since.
  const repeat = await existingOrder(db, storeId, input.idempotencyKey);
  if (repeat) return { order: (await getGuestOrder(db, merchant.id, repeat.id))!, created: false };

  const { catalog, runtime, lines, totals, quote, onBill } = await prepareGuestOrder(db, merchant.id, entry, input, now);
  if (totals.grandTotal !== input.expectedGrandTotal) {
    throw new GuestOrderError("price_changed", "Harga atau biaya berubah. Periksa total baru sebelum memesan.", {
      expectedGrandTotal: input.expectedGrandTotal,
      ...quote,
    });
  }

  // Guests share addresses (cafe Wi-Fi, mobile carriers), so the per-address limit is loose; this
  // caps what one store takes from the web at all, so a flood cannot bury its kitchen.
  if (!(await consumeRate(db, "guest_order_store", storeId, undefined, now))) {
    throw new GuestOrderError("rate_limited", "Toko sedang menerima terlalu banyak pesanan online. Coba lagi sebentar lagi.");
  }

  const orderId = randomUUID();
  try {
    await retryOnDeadlock(() => db.transaction().execute(async (trx) => {
      const date = businessDate(runtime, now);
      const number = await nextOrderNumber(trx, storeId, runtime, date);
      const sessionId = onBill ? await openTableSession(trx, storeId, entry.table!.id) : null;
      await trx
        .insertInto("orders")
        .values({
          id: orderId,
          merchant_id: merchant.id,
          store_id: storeId,
          source: entry.table ? "qr_table" : "web",
          channel: input.channel,
          table_id: entry.table?.id ?? null,
          table_session_id: sessionId,
          business_date: date,
          order_no: number.orderNo,
          queue_number: number.queueNumber,
          customer_name: input.customerName,
          customer_phone: input.customerPhone,
          notes: input.notes,
          subtotal: totals.subtotal,
          discount_total: totals.discountTotal,
          charge_total: totals.chargeTotal,
          rounding_amount: totals.roundingAmount,
          rounding_mode: totals.roundingMode,
          grand_total: totals.grandTotal,
          status: "placed",
          payment_status: onBill ? "on_bill" : "pay_at_counter",
          idempotency_key: input.idempotencyKey,
          placed_at: now,
        })
        .execute();
      await trx
        .insertInto("order_items")
        .values(
          lines.map((line) => ({
            id: line.id,
            order_id: orderId,
            parent_order_item_id: line.parentId,
            dish_id: line.dishId,
            customization_option_id: line.optionId,
            depth: line.depth,
            name_snapshot: line.name,
            group_name_snapshot: line.groupName,
            sku_snapshot: line.sku,
            plu_snapshot: line.plu,
            unit_price: line.unitPrice,
            qty: line.qty,
            line_total: line.lineTotal,
            note: line.note,
            sort_order: line.sortOrder,
            tax_category_id_snapshot: line.taxCategoryId,
          })),
        )
        .execute();
      await insertCharges(trx, orderId, totals.charges);
      await trx
        .insertInto("order_status_history")
        .values({ order_id: orderId, to_status: "placed", actor_type: "customer", note: "Servana Order", created_at: now })
        .execute();
      await recordGuestSaleStock(trx, storeId, lines, catalog);
      if (sessionId) await recomputeTableSession(trx, sessionId);
      // Paid at the counter or on the bill, so it goes to the POS now (CLAUDE.md); a store without a POS gets no job.
      await enqueueOrderPush(trx, orderId);
    }));
  } catch (error) {
    // Two taps that raced past the first check: the one that lost returns the order the other saved.
    const code = (error as { code?: string; constraint?: string }).code;
    const constraint = (error as { constraint?: string }).constraint;
    if (code === "23505" && constraint === "orders_store_id_idempotency_key_key") {
      const winner = await existingOrder(db, storeId, input.idempotencyKey);
      if (winner) return { order: (await getGuestOrder(db, merchant.id, winner.id))!, created: false };
    }
    throw error;
  }

  // After commit, so the kitchen never prints an order that was rolled back. A failure here leaves the
  // order saved; Counter shows it and the cashier can print the ticket from there.
  try {
    await queueKitchenTicketsForOrder(db, storeId, orderId, now);
  } catch (error) {
    console.error(`kitchen tickets for guest order ${orderId} were not queued`, error);
  }
  return { order: (await getGuestOrder(db, merchant.id, orderId))!, created: true };
}
