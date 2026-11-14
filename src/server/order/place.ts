import "server-only";
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import { normalizePhone } from "@/lib/contact";
import { FormRuleError, checkFormAnswers, parseAnswerInput, type FormAnswer, type FormField } from "@/lib/ordering/forms";
import { firstDishOverLimit } from "@/lib/ordering/dish-limit";
import { GUEST_ITEM_NOTE_MAX, GUEST_MAX_DEPTH, GUEST_MAX_QTY, GUEST_OPTION_QTY_MAX } from "@/lib/ordering/guest-order";
import type { PaymentLineItem } from "@/lib/integrations/payment-provider";
import { amountInRange } from "@/lib/ordering/cart";
import { paymentFailureMessage, type PaymentFailure } from "@/lib/payments/failure";
import { retryOnDeadlock } from "@/server/db/retry";
import type { DB } from "@/server/db/types";
import { loadCatalog, type Catalog } from "@/server/counter/catalog";
import { businessDate, loadStoreRuntime } from "@/server/counter/context";
import { CounterError } from "@/server/counter/errors";
import { int, uuid } from "@/server/counter/input";
import { queueKitchenTicketsForOrder } from "@/server/counter/printing";
import { buildOrderLines, nextOrderNumber, type ItemInput, type OptionInput, type OrderLine } from "@/server/counter/orders";
import { consumeRate } from "@/server/limits";
import type { CartLine as CrmCartLine } from "@/server/crm/contracts";
import { identifyCustomer } from "@/server/crm/customers";
import { ERASED_NUMBER_MESSAGE, isPhoneErased } from "@/server/crm/erased-identities";
import { crmDb, type CrmConn, type CrmTx } from "@/server/crm/db";
import { markPhoneVerified, memberIdForPhone, readGuestSession } from "@/server/crm/guest";
import { readSavedProgram } from "@/server/crm/program";
import { stampRewardOnSale } from "@/server/crm-bridge";
import { linkAcceptedOffers, stampOrderArm } from "./offer-link";
import { checkVoucher, holdVoucherForOrder, settleVoucherHolds, VOUCHER_HELD_MESSAGE, type VoucherContext } from "@/server/crm/vouchers";
import { getPublicGateway, loadActiveGateway, type PaymentGateway, type ProviderFactory } from "@/server/payments/gateway";
import { OnlinePaymentError, PAYMENT_ENDED, latestPaymentSession, startPayment, type GuestPaymentSession } from "@/server/payments/online";
import { voucherHoldUntil } from "@/server/payments/settlement";
import { takeOrderIngredients } from "@/server/costing/deduction";
import { withoutBillDiscount, type PromotionResult } from "@/server/promotions/engine";
import { claimPromotions, PromotionUnavailableError, promotionsForCart } from "@/server/promotions/runtime";
import { computeOrderTotals, type AppliedCharge, type OrderTotals } from "@/server/pricing/order-pricing";
import { loadStorePricing } from "@/server/pricing/store-pricing";
import { storeOrderingState } from "@/server/stores/availability";
import { effectiveTiming, guestTiming } from "@/lib/stores/channel-rules";
import { NO_PAYMENT_MESSAGE } from "@/lib/ordering/copy";
import { storesTakingCounterMoney } from "@/server/payments/counter-cash";
import { getStoreChannels, type PaymentTiming } from "@/server/stores/config";
import { BrokenFormError, loadFormFields } from "@/server/stores/forms";
import type { PaymentChannel, PlacedOrderItem } from "@/types/ordering";
import { BUZZER_TAKEN_MESSAGE, checkBuzzer } from "@/lib/ordering/buzzer";
import { isBuzzerTaken, loadBuzzerRules } from "./buzzer";
import { TABLE_UNAVAILABLE_MESSAGE, contactExempt, loadMethodOffers, paymentChannelOf, guestCheckoutRules, resolveEntry, type EntryRequest, type GuestChannel, type ResolvedEntry } from "./menu";
import { checkPickup } from "./preorder";
import { catalogStock, offScheduleLine, shortStock, stockNeeded } from "./sellable";
import { pickupSlots } from "./schedule";
import { nothingDue } from "@/lib/ordering/nothing-due";
import { loyaltySettled } from "@/lib/ordering/loyalty-settled";
import { tillHoldUntil } from "@/server/crm-bridge/holds";
import { findTestPass, recomputeTableSession, testOrderColumns } from "./test-orders";

/*
 * Orders guests place from Servana Order (a table QR, a takeaway link or the plain menu link). The
 * server decides the store, table and channel from the link the guest scanned, never from the body;
 * re-checks every dish, customization and price against the menu in the database; prices the order
 * with the store's charge rules; and saves it once per idempotency key.
 *
 * An order paid at the counter waits for that payment before it reaches the kitchen (#442, ADR-028
 * amendment): it is saved with `kitchen_awaits_payment` and released when Counter settles it. One on
 * the table's open bill, a test order and an Rp0 order go to the kitchen at once. An order on a
 * channel paid online first is saved as `pending_payment` and opens a payment with the merchant's
 * gateway (ADR-034); it reaches the kitchen only once the server has verified that payment. Without a connected gateway such a channel is paid at the counter for now
 * (`effectiveTiming`, ADR-034): the order is saved as a pay-at-counter order, never as paid.
 */

export type GuestOrderErrorCode =
  | "invalid_input"
  | "not_found"
  | "view_only"
  | "closed"
  | "paused"
  | "channel_unavailable"
  | "table_unavailable"
  | "mode_unavailable"
  | "invalid_form"
  | "form_unavailable"
  | "store_unavailable"
  | "store_changed"
  | "table_changed"
  | "mode_changed"
  | "online_payment_unavailable"
  | "no_payment"
  | "payment_method_unavailable"
  | "payment_unavailable"
  | "payment_below_minimum"
  | "payment_above_maximum"
  | "payment_phone_invalid"
  | "payment_timeout"
  | "payment_refused"
  | "payment_in_progress"
  | "unavailable"
  | "invalid_choice"
  | "below_minimum"
  | "qty_limit"
  | "price_changed"
  | "slot_unavailable"
  | "buzzer_taken"
  | "voucher_unavailable"
  | "test_expired"
  | "rate_limited";

const STATUS: Record<GuestOrderErrorCode, number> = {
  invalid_input: 400,
  not_found: 404,
  view_only: 409,
  closed: 409,
  paused: 409,
  channel_unavailable: 409,
  table_unavailable: 409,
  mode_unavailable: 409,
  invalid_form: 422,
  form_unavailable: 503,
  store_unavailable: 409,
  store_changed: 409,
  table_changed: 409,
  mode_changed: 409,
  online_payment_unavailable: 409,
  no_payment: 409,
  payment_method_unavailable: 409,
  payment_unavailable: 502,
  payment_below_minimum: 422,
  payment_above_maximum: 422,
  payment_phone_invalid: 422,
  payment_timeout: 503,
  payment_refused: 502,
  payment_in_progress: 409,
  unavailable: 409,
  invalid_choice: 422,
  below_minimum: 422,
  qty_limit: 422,
  price_changed: 409,
  slot_unavailable: 409,
  buzzer_taken: 409,
  voucher_unavailable: 409,
  test_expired: 409,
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
  /** A CRM voucher code to redeem, from the loyalty sheet or typed (ADR-035). Needs a guest session. */
  voucherCode: string | null;
  /** Add-on offers the guest took (ids of `crm_offer_impressions`); the sale is credited to them once the order completes. */
  offerImpressionIds?: string[];
  /** The guest's assignment in Kak Servi's random split (ROB-06a); the order is stamped with its arm. */
  robotArmAssignmentId?: string | null;
  /** Built through Kak Servi's chat (ROB-10): a label for staff, claimed by the browser or set by the WhatsApp flow. */
  viaRobot?: boolean;
  /** How the guest will pay an order paid online first; ignored for counter and open-bill orders. */
  paymentChannel: PaymentChannel | null;
  /** The exact method inside that channel (a bank, a wallet), when the guest chose one; it must be among the ones the store offers. */
  paymentMethod: string | null;
  /** Answers to the channel's or order mode's form, by field id; checked against the template when placed. */
  formAnswers: Record<string, string>;
  /**
   * The store the cart was filled at, from the page that sent it (#417). Another tab may since have switched
   * the entry cookie to another store; the order is then refused, never moved. Absent from older pages.
   */
  storeId?: string | null;
  /**
   * The table the cart was filled at (null = away from a table), from the page that sent it (#473). Another
   * tab may since have scanned another table or left the table; the order is then refused, never moved.
   * Absent (undefined) from older pages, which are checked by the cookie alone.
   */
  tableId?: string | null;
  /**
   * The order mode the cart was filled under (null = no mode), from the page that sent it (#487). Another tab
   * may since have opened another mode's link; the order is then refused, never placed under that mode.
   * Absent (undefined) from older pages, which are checked by the cookie alone.
   */
  modeId?: string | null;
  /** The pickup slot the guest picked for a scheduled takeaway order (ADR-043); null = now. Checked against the server's slots. */
  scheduledFor: Date | null;
  /** What the guest typed in "Nomor buzzer"; judged against the store's setting when the order is placed (ADR-098). */
  buzzerNumber: string | null;
}

export const GUEST_LIMITS = { items: 40, qty: GUEST_MAX_QTY, optionQty: GUEST_OPTION_QTY_MAX, depth: GUEST_MAX_DEPTH, optionRowsPerItem: 60, orderRows: 400, note: GUEST_ITEM_NOTE_MAX, name: 40, phone: 20, orderNote: 200 } as const;

const invalid = (message: string, field: string) => new GuestOrderError("invalid_input", message, { field });

/** Depth, 30 per list and qty alone allow millions of option rows; each `order_items` row is one dish or one option taken. */
const TOO_BIG = "Pesanan terlalu besar. Kurangi pilihan atau pisahkan jadi dua pesanan.";
const tooBig = (field: string) => invalid(TOO_BIG, field);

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

/**
 * Whether the built lines stay within the row limits. `parseOptions` stops a request early; this is the
 * same rule on the lines, for a cart that did not come through it (the WhatsApp agent's).
 */
export function orderTooBig(lines: readonly Pick<OrderLine, "depth">[]): boolean {
  let optionRows = 0;
  for (const line of lines) {
    optionRows = line.depth === 0 ? 0 : optionRows + 1;
    if (optionRows > GUEST_LIMITS.optionRowsPerItem) return true;
  }
  return lines.length > GUEST_LIMITS.orderRows;
}

/** Rows still allowed while one cart is read: for the item being read, and for the whole order (its dishes already counted). */
interface RowBudget {
  item: number;
  order: number;
}

function parseOptions(value: unknown, field: string, depth: number, budget: RowBudget): GuestOptionInput[] {
  if (value === undefined) return [];
  if (depth > GUEST_LIMITS.depth) throw invalid("Pilihan terlalu bertingkat.", field);
  return asArray(value, field, 30).map((raw, index) => {
    const path = `${field}[${index}]`;
    if (typeof raw !== "object" || raw === null) throw invalid(`${path} tidak valid.`, path);
    // Counted before the children are read, so a huge tree stops early.
    if ((budget.item -= 1) < 0 || (budget.order -= 1) < 0) throw tooBig(path);
    const option = raw as Record<string, unknown>;
    return {
      optionId: parse(uuid, option.optionId, `${path}.optionId`),
      qty: option.qty === undefined ? 1 : parse(int({ min: 1, max: GUEST_LIMITS.optionQty }), option.qty, `${path}.qty`),
      options: parseOptions(option.options, `${path}.options`, depth + 1, budget),
    };
  });
}

/**
 * The cart as the checkout page sends it to see the server's total before placing the order. The
 * phone, when given and the guest has no session, decides member-only promos and per-guest promo
 * limits; the voucher code is priced for the guest session's member.
 */
export type GuestQuoteInput = Pick<GuestOrderInput, "channel" | "items" | "storeId" | "tableId" | "modeId"> & { customerPhone?: string | null; voucherCode?: string | null };

/** Checks the request body's shape and sizes. Whether the dishes and choices are valid is decided later, against the menu. */
export function parseGuestQuoteInput(body: unknown): GuestQuoteInput {
  const { raw, channel, items, storeId, tableId, modeId } = parseCart(body);
  return { channel, items, storeId, tableId, modeId, customerPhone: optionalPhone(raw.customerPhone), voucherCode: optionalVoucherCode(raw.voucherCode) };
}

/** A voucher code as CRM writes them: letters, digits and dashes, compared in upper case. */
function optionalVoucherCode(value: unknown): string | null {
  const text = optionalText(value, "voucherCode", 24);
  if (text === null) return null;
  const code = text.toUpperCase();
  if (!/^[A-Z0-9-]{3,24}$/.test(code)) throw invalid("Kode voucher hanya huruf, angka dan tanda hubung.", "voucherCode");
  return code;
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseGuestOrderInput(body: unknown): GuestOrderInput {
  const { raw, channel, items, storeId, tableId, modeId } = parseCart(body);
  return {
    idempotencyKey: parse(uuid, raw.idempotencyKey, "idempotencyKey"),
    channel,
    items,
    storeId,
    tableId,
    modeId,
    customerName: optionalText(raw.customerName, "customerName", GUEST_LIMITS.name),
    customerPhone: optionalPhone(raw.customerPhone),
    notes: optionalText(raw.notes, "notes", GUEST_LIMITS.orderNote),
    expectedGrandTotal: parse(int({ min: 0 }), raw.expectedGrandTotal, "expectedGrandTotal"),
    voucherCode: optionalVoucherCode(raw.voucherCode),
    offerImpressionIds: Array.isArray(raw.offerImpressionIds) ? raw.offerImpressionIds.filter((id): id is string => typeof id === "string" && UUID_SHAPE.test(id)).slice(0, 5) : [],
    robotArmAssignmentId: typeof raw.robotArmAssignmentId === "string" && UUID_SHAPE.test(raw.robotArmAssignmentId) ? raw.robotArmAssignmentId : null,
    viaRobot: raw.viaRobot === true,
    paymentChannel: optionalPaymentChannel(raw.paymentChannel),
    paymentMethod: typeof raw.paymentMethod === "string" && /^[a-z][a-z_]{1,31}$/.test(raw.paymentMethod) ? raw.paymentMethod : null,
    formAnswers: answerInput(raw.formAnswers),
    scheduledFor: optionalInstant(raw.scheduledFor),
    buzzerNumber: optionalBuzzer(raw.buzzerNumber),
  };
}

/** Text or a number, kept as text: the range and the store's mode are judged later, with the store's setting. */
function optionalBuzzer(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "number" && Number.isInteger(value)) return String(value);
  if (typeof value !== "string" || value.length > 20) throw invalid("Nomor buzzer tidak valid.", "buzzerNumber");
  return value;
}

function answerInput(value: unknown): Record<string, string> {
  try {
    return parseAnswerInput(value);
  } catch (error) {
    if (error instanceof FormRuleError) throw invalid(error.message, "formAnswers");
    throw error;
  }
}

/** An ISO instant as the quote's slots carry it. Whether it is a slot is decided against the store, later. */
function optionalInstant(value: unknown): Date | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T/.test(value)) throw invalid("Jam ambil tidak valid.", "scheduledFor");
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) throw invalid("Jam ambil tidak valid.", "scheduledFor");
  return at;
}

const PAYMENT_CHANNELS: readonly PaymentChannel[] = ["QRIS", "GOPAY", "SHOPEEPAY", "DANA", "OVO", "VIRTUAL_ACCOUNT", "CARD", "CASHAC"];

function optionalPaymentChannel(value: unknown): PaymentChannel | null {
  if (value === undefined || value === null) return null;
  if (!PAYMENT_CHANNELS.includes(value as PaymentChannel)) throw invalid("Metode pembayaran tidak dikenal.", "paymentChannel");
  return value as PaymentChannel;
}

function parseCart(body: unknown): { raw: Record<string, unknown>; channel: GuestChannel; items: GuestItemInput[]; storeId: string | null; tableId: string | null | undefined; modeId: string | null | undefined } {
  if (typeof body !== "object" || body === null) throw invalid("Isi permintaan tidak valid.", "body");
  const raw = body as Record<string, unknown>;
  const channel = raw.channel;
  if (channel !== "dine_in" && channel !== "takeaway") throw invalid("Pilih makan di tempat atau dibawa pulang.", "channel");
  const rawItems = asArray(raw.items, "items", GUEST_LIMITS.items);
  const budget: RowBudget = { item: 0, order: GUEST_LIMITS.orderRows - rawItems.length };
  const items = rawItems.map((value, index) => {
    const path = `items[${index}]`;
    if (typeof value !== "object" || value === null) throw invalid(`${path} tidak valid.`, path);
    const item = value as Record<string, unknown>;
    budget.item = GUEST_LIMITS.optionRowsPerItem;
    return {
      dishId: parse(uuid, item.dishId, `${path}.dishId`),
      qty: parse(int({ min: 1, max: GUEST_LIMITS.qty }), item.qty, `${path}.qty`),
      note: optionalText(item.note, `${path}.note`, GUEST_LIMITS.note),
      options: parseOptions(item.options, `${path}.options`, 1, budget),
    };
  });
  if (!items.length) throw invalid("Keranjang masih kosong.", "items");
  const storeId = raw.storeId === undefined || raw.storeId === null ? null : parse(uuid, raw.storeId, "storeId");
  // Unlike the store, null is an answer here: the cart was filled away from a table.
  const tableId = raw.tableId === undefined ? undefined : raw.tableId === null ? null : parse(uuid, raw.tableId, "tableId");
  const modeId = raw.modeId === undefined ? undefined : raw.modeId === null ? null : parse(uuid, raw.modeId, "modeId");
  return { raw, channel, items, storeId, tableId, modeId };
}

/** The guest's items with a server-made id on every line, as Counter's line builder takes them. */
function withLineIds(items: readonly GuestItemInput[]): ItemInput[] {
  const options = (list: readonly GuestOptionInput[]): OptionInput[] =>
    list.map((option) => ({ id: randomUUID(), optionId: option.optionId, qty: option.qty, options: options(option.options) }));
  return items.map((item) => ({ id: randomUUID(), dishId: item.dishId, qty: item.qty, note: item.note ?? undefined, options: options(item.options) }));
}

/** Each cart item's total, its customizations at every level included, in the order the cart sent them (#389). */
function cartLineTotals(inputs: readonly ItemInput[], lines: readonly OrderLine[]): number[] {
  const topOf = new Map<string, string>();
  const totalOf = new Map<string, number>();
  for (const line of lines) {
    const top = line.parentId ? (topOf.get(line.parentId) ?? line.parentId) : line.id;
    topOf.set(line.id, top);
    totalOf.set(top, (totalOf.get(top) ?? 0) + line.lineTotal);
  }
  return inputs.map((input) => {
    const total = totalOf.get(input.id);
    // Every cart item becomes a top-level line; a missing one is a programming error, not a Rp0 line.
    if (total === undefined) throw new Error(`No priced line for cart item ${input.id}.`);
    return total;
  });
}

/** Top-level dishes must be on the guest menu right now: in a category that is on schedule, and on their own schedule. */
async function checkSchedules(db: Kysely<DB>, catalog: Catalog, lines: readonly OrderLine[], timezone: string, now: Date) {
  const line = await offScheduleLine(db, catalog, lines, timezone, now);
  if (line) throw new GuestOrderError("unavailable", `${line.name} sedang tidak tersedia.`, { dishId: line.dishId });
}

function checkStock(needed: ReadonlyMap<string, number>, stock: ReadonlyMap<string, { onHand: number; autoSoldOut: boolean }>, catalog: Catalog) {
  const short = shortStock(needed, stock, catalog);
  if (short) {
    const { dishId, name, onHand } = short;
    throw new GuestOrderError("unavailable", onHand > 0 ? `Stok ${name} tinggal ${onHand}.` : `${name} sudah habis.`, { dishId, onHand });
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
  /** The pager number the guest typed at checkout (ADR-098); null when the store did not ask or the guest left it blank. */
  buzzerNumber: number | null;
  channel: string;
  tableCode: string | null;
  status: string;
  paymentStatus: string;
  subtotal: number;
  discountTotal: number;
  /** Each promo, member's voucher (with its code) or cashier discount on the order, summed over its lines. */
  discounts: { name: string; code: string | null; amount: number }[];
  chargeTotal: number;
  roundingAmount: number;
  grandTotal: number;
  charges: { name: string; amount: number; isInclusive: boolean }[];
  items: PlacedOrderItem[];
  placedAt: Date;
  /** The pickup time of a scheduled order, with the store's zone to show it in; null = as soon as ready. */
  pickup: { at: Date; timeZone: string } | null;
  /** The newest online payment, for an order paid online first; null otherwise. */
  payment: GuestPaymentSession | null;
  /** A test order from Studio's "Coba" (ADR-058). */
  isTest: boolean;
  /** Set on a cancelled order only. */
  cancellation: { by: "store" | "payment"; reason: string | null } | null;
  /**
   * Rupiah of this order's refunds not yet returned: an EDC or QRIS refund stays pending until staff return it
   * in the provider's dashboard (ADR-034), so the page says "returned" only once this is 0 (#387).
   */
  refundPending: number;
  /** Whether it owes nothing and never did (#534): the page then asks for no payment and shows a plain "Total". */
  nothingDue: boolean;
}

/** The orders a guest's status page serves: their own, placed on the web, at a table QR or from WhatsApp. */
export const GUEST_ORDER_SOURCES = ["web", "qr_table", "whatsapp"];

/**
 * What the guest sees about an order: numbers, status, totals and lines. Nothing about staff or devices.
 * `sources` widens it for the Counter receipt page (#402), which reaches
 * a Counter order only through its receipt token.
 */
export async function getGuestOrder(db: Kysely<DB>, merchantId: string, orderId: string, sources: readonly string[] = GUEST_ORDER_SOURCES): Promise<PlacedGuestOrder | null> {
  const order = await db
    .selectFrom("orders as o")
    .leftJoin("dining_tables as t", "t.id", "o.table_id")
    .innerJoin("stores as s", "s.id", "o.store_id")
    .select([
      "o.id",
      "o.order_no",
      "o.queue_number",
      "o.buzzer_number",
      "o.channel",
      "o.scheduled_at",
      "s.timezone",
      "t.code as table_code",
      "o.status",
      "o.payment_status",
      "o.subtotal",
      "o.discount_total",
      "o.charge_total",
      "o.rounding_amount",
      "o.grand_total",
      "o.placed_at",
      "o.is_test",
      "o.cancel_reason",
    ])
    .where("o.id", "=", orderId)
    .where("o.merchant_id", "=", merchantId)
    .where("o.source", "in", [...sources])
    .executeTakeFirst();
  if (!order) return null;
  const [items, charges, discounts, payment, pendingRefund] = await Promise.all([
    db
      .selectFrom("order_items as oi")
      // The dish's English name today, for a guest on EN (ADR-042). The order keeps name_snapshot.
      .leftJoin("dishes as d", (join) => join.onRef("d.id", "=", "oi.dish_id").on("d.merchant_id", "=", merchantId))
      .select(["oi.id", "oi.parent_order_item_id", "oi.depth", "oi.name_snapshot", "d.name_en", "oi.qty", "oi.line_total", "oi.note", "oi.voided_at"])
      .where("oi.order_id", "=", orderId)
      .orderBy("oi.depth")
      .orderBy("oi.sort_order")
      .execute(),
    db.selectFrom("order_charges").select(["name", "amount", "is_inclusive", "sequence"]).where("order_id", "=", orderId).orderBy("sequence").execute(),
    // A dish promo has one row per discounted line; the guest sees one amount per promo or voucher.
    db
      .selectFrom("order_discounts")
      .select((eb) => ["name", "code", eb.fn.sum<string>("amount").as("amount")])
      .where("order_id", "=", orderId)
      .groupBy(["promotion_id", "applied_by", "name", "code"])
      .orderBy("name")
      .execute(),
    latestPaymentSession(db, merchantId, orderId),
    // A QRIS taken against the whole table bill is flagged with the bill, not an order (#488): every round
    // still on that bill shows it, since the guest watches only their own order's page.
    db
      .selectFrom("refunds as r")
      .select((eb) => eb.fn.sum<string>("r.amount").as("amount"))
      .where("r.status", "=", "pending")
      .where((eb) =>
        eb.or([
          eb.and([eb("r.order_id", "=", orderId), eb.exists(eb.selectFrom("orders as ro").select("ro.id").whereRef("ro.id", "=", "r.order_id").where("ro.merchant_id", "=", merchantId))]),
          eb.and([
            eb("r.order_id", "is", null),
            eb("r.table_session_id", "=", eb.selectFrom("orders as bo").select("bo.table_session_id").where("bo.id", "=", orderId).where("bo.merchant_id", "=", merchantId)),
          ]),
        ]),
      )
      .executeTakeFirst(),
  ]);
  const live = items.filter((item) => !item.voided_at);
  // Customizations are listed under their top-level dish, deeper levels included.
  const topOf = new Map<string, string>();
  for (const item of live) topOf.set(item.id, item.parent_order_item_id ? (topOf.get(item.parent_order_item_id) ?? item.parent_order_item_id) : item.id);
  return {
    id: order.id,
    orderNo: order.order_no,
    queueNumber: order.queue_number,
    buzzerNumber: order.buzzer_number,
    channel: order.channel,
    tableCode: order.table_code,
    status: order.status,
    paymentStatus: order.payment_status,
    isTest: order.is_test,
    subtotal: Number(order.subtotal),
    discountTotal: Number(order.discount_total),
    discounts: discounts.map((d) => ({ name: d.name, code: d.code, amount: Number(d.amount) })),
    chargeTotal: Number(order.charge_total),
    roundingAmount: Number(order.rounding_amount),
    grandTotal: Number(order.grand_total),
    charges: charges.map((c) => ({ name: c.name, amount: Number(c.amount), isInclusive: c.is_inclusive })),
    items: live
      .filter((item) => item.depth === 0)
      .map((item) => {
        const options = live.filter((o) => o.depth > 0 && topOf.get(o.id) === item.id);
        const indexOf = new Map(options.map((o, index) => [o.id, index]));
        const hasEnglish = item.name_en !== null || options.some((o) => o.name_en !== null);
        return {
          name: item.name_snapshot,
          qty: item.qty,
          lineTotal: Number(item.line_total) + options.reduce((sum, o) => sum + Number(o.line_total), 0),
          options: options.map((o) => o.name_snapshot),
          // Display only: which option each one was picked under, so nested picks read nested (#364).
          optionParents: options.map((o) => (o.parent_order_item_id ? (indexOf.get(o.parent_order_item_id) ?? null) : null)),
          // How many of the option one unit of its parent takes: a stored quantity counts every dish on the line (#526).
          optionQtys: options.map((o) => {
            const parentQty = o.parent_order_item_id === item.id ? item.qty : (options.find((p) => p.id === o.parent_order_item_id)?.qty ?? item.qty);
            return Math.max(1, Math.round(o.qty / Math.max(parentQty, 1)));
          }),
          note: item.note,
          en: hasEnglish
            ? { name: item.name_en ?? item.name_snapshot, options: options.map((o) => o.name_en ?? o.name_snapshot) }
            : null,
        };
      }),
    placedAt: order.placed_at,
    pickup: order.scheduled_at ? { at: order.scheduled_at, timeZone: order.timezone } : null,
    payment,
    cancellation: guestCancellation(order.status, order.cancel_reason),
    refundPending: Number(pendingRefund?.amount ?? 0),
    nothingDue: nothingDue({ grandTotal: Number(order.grand_total), paymentStatus: order.payment_status }),
  };
}

/**
 * Who ended a cancelled order, for the guest's status page (#164): the payment clock, or the store,
 * with the reason the cashier picked. Other order notes stay with staff.
 */
function guestCancellation(status: string, reason: string | null): PlacedGuestOrder["cancellation"] {
  if (status !== "cancelled") return null;
  if (reason === PAYMENT_ENDED) return { by: "payment", reason: null };
  return { by: "store", reason: reason?.trim() || null };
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
  /** The promos the server applies to this cart right now (the voucher is in `discount`). */
  discounts: { name: string; amount: number }[];
  /** What the promos and the voucher take off together. */
  discountTotal: number;
  /**
   * Member-only promos this cart would get from a member. Not in the total: the phone is checked when
   * the order is sent, so a quote never tells whether a phone belongs to a member.
   */
  memberPromotions: string[];
  /** The member's voucher on this cart, priced by the server. It takes the bill promo's place (ADR-044). */
  discount: { code: string; name: string; amount: number } | null;
  /** Why the voucher asked for does not apply, in the guest's terms; the quote is then without it. */
  voucherError: { code: string; message: string } | null;
  charges: { name: string; amount: number; isInclusive: boolean }[];
  roundingAmount: number;
  grandTotal: number;
  /** How this order is paid: at the counter, on the table's open bill, or online before the kitchen sees it. */
  payment: "counter" | "bill" | "online";
  /** The total is Rp0: there is nothing to pay, so checkout asks for no payment and none is opened (#534, #547). */
  nothingDue: boolean;
  minOrderAmount: number;
  /** Pickup slots when this store takes scheduled takeaway orders (ADR-043); null otherwise. */
  preorder: { timeZone: string; slots: { at: string; date: string; time: string }[] } | null;
  /**
   * Each cart line's price before discounts, its customizations included, in the order the cart sent
   * them. They add up to `subtotal`, so checkout can show the lines the total is made of (#389).
   */
  lineTotals: number[];
}

/** The active merchant behind a guest link. */
export async function findMerchant(db: Kysely<DB>, merchantSlug: string) {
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

/**
 * A cart filled at one store and sent while the entry cookie points at another (#417): another tab switched
 * store, or the store was switched off and the page fell back to another. Refused, so the order never
 * reaches the wrong kitchen. A page that sends no store (loaded before #417) is checked by the cookie alone.
 */
export function checkCartStore(entryStoreId: string, cartStoreId: string | null | undefined) {
  if (cartStoreId && cartStoreId !== entryStoreId) {
    throw new GuestOrderError("store_changed", "Cabang pesananmu berganti di tab lain. Muat ulang halaman, lalu periksa keranjang sebelum mengirim.");
  }
}

/**
 * A cart filled at one table (or away from a table) and sent while the entry cookie points elsewhere (#473):
 * another tab scanned another table's QR, or opened the store's takeaway link. Refused like a store change,
 * so a dine-in order never lands on the wrong table's bill. A page that sends no table (undefined, loaded
 * before #473) is checked by the cookie alone.
 */
export function checkCartTable(entryTableId: string | null, cartTableId: string | null | undefined) {
  if (cartTableId !== undefined && cartTableId !== entryTableId) {
    throw new GuestOrderError("table_changed", "Meja pesananmu berganti di tab lain. Muat ulang halaman, lalu periksa keranjang sebelum mengirim.");
  }
}

/**
 * The same guard for the order mode (#487): a cart filled under one mode and sent while the entry cookie points
 * at another mode, or at none, is refused. The mode decides the form, the channel and the pricing. A page that
 * sends no mode (undefined) is checked by the cookie alone.
 */
export function checkCartMode(entryModeId: string | null, cartModeId: string | null | undefined) {
  if (cartModeId !== undefined && cartModeId !== entryModeId) {
    throw new GuestOrderError("mode_changed", "Cara pesananmu berganti di tab lain. Muat ulang halaman, lalu periksa keranjang sebelum mengirim.");
  }
}

/** The store (and table) of the link the guest scanned. */
export async function findEntry(db: Kysely<DB>, merchantId: string, entryRequest: EntryRequest) {
  const entry = await resolveEntry(db, merchantId, entryRequest);
  if (!entry) throw new GuestOrderError("not_found", "Cabang tidak ditemukan.");
  // A table QR that was rotated or switched off falls back to the plain menu link, which must not silently
  // drop the table. At a counter dine-in store it is dropped on purpose: the page opened as the store link (#139).
  if (entryRequest.kind === "table" && !entry.table && !entry.tableQrAtCounter) {
    throw new GuestOrderError("table_unavailable", TABLE_UNAVAILABLE_MESSAGE);
  }
  // The same for an order mode: ordering without it would drop the room number the kitchen needs.
  if (entryRequest.kind === "mode" && !entry.mode) {
    throw new GuestOrderError("mode_unavailable", "Link pesanan ini sudah tidak aktif. Minta link baru ke cabang.");
  }
  // A picked store that has since closed for good falls back too; the order must not go to another branch.
  if (entry.staleChoice) {
    throw new GuestOrderError("store_unavailable", "Cabang ini sudah tidak aktif. Pilih cabang lain.");
  }
  return entry;
}

/**
 * Everything checked before an order may be saved: the store takes orders now, the channel is on and
 * paid at the counter or on the bill, every dish and customization is valid and on the menu, and the
 * total is priced with the store's own rules.
 */
async function prepareGuestOrder(
  db: Kysely<DB>,
  merchantId: string,
  entry: ResolvedEntry,
  cart: GuestQuoteInput,
  member: GuestMember | null,
  now: Date,
  onVoucherRefused: "quote" | "throw",
  /**
   * An order already saved with this cart, priced again before a new payment: its own voucher hold
   * and promo use do not count against their limits.
   */
  savedOrderId: string | null = null,
  /** Look the phone up for member-only promos: only when the order is being placed (ADR-044). */
  verifyMember = false,
  scheduledFor: Date | null = null,
  /** A test order (ADR-058): placed whatever the store's hours, paid at the counter, never online or on a bill. */
  test = false,
  /** An order from WhatsApp: paid at the counter whatever the channel's timing, as no payment link is made yet (ADR-090). */
  counterOnly = false,
  /** The way to pay the guest picked; "CASHAC" (Bayar di kasir) turns a channel paid online first into one paid at the cashier. */
  chosenChannel: PaymentChannel | null = null,
) {
  const storeId = entry.storeId;
  if (!entry.channels.includes(cart.channel)) {
    throw new GuestOrderError("channel_unavailable", "Cara pesan ini tidak tersedia di cabang ini.", { channel: cart.channel });
  }
  const [ordering, channels, runtime, store] = await Promise.all([
    storeOrderingState(db, storeId, now),
    getStoreChannels(db, storeId),
    loadStoreRuntime(db, storeId),
    db.selectFrom("stores").select("timezone").where("id", "=", storeId).executeTakeFirstOrThrow(),
  ]);
  if (!test && ordering.mode === "view_only") throw new GuestOrderError("view_only", "Menu ini hanya untuk dilihat. Pesan langsung ke kasir.");
  if (!test && !ordering.open) {
    // The merchant's note for guests rides along, so checkout can show it with the refusal.
    const note = ordering.message ? { message: ordering.message } : {};
    throw ordering.reason === "paused"
      ? new GuestOrderError("paused", "Cabang sedang tidak menerima pesanan online.", ordering.message ? note : undefined)
      : new GuestOrderError("closed", "Cabang sedang tutup.", { reason: ordering.reason, ...note });
  }
  const channel = channels.find((c) => c.channel === cart.channel);
  if (!channel?.isEnabled) throw new GuestOrderError("channel_unavailable", "Cara pesan ini tidak tersedia di cabang ini.", { channel: cart.channel });
  // A scheduled pickup is valid only when it is one of the slots computed here, never because the browser sent it.
  const preorder = cart.channel === "takeaway" && channel.preorder?.enabled ? channel.preorder : null;
  const slots = preorder ? await pickupSlots(db, storeId, store.timezone, preorder, now) : [];
  // A pickup time when pre-order is off, or on dine in, is refused; it never falls back to an order for now.
  const pickup = checkPickup(scheduledFor, preorder, slots);
  if (!pickup.ok) {
    throw new GuestOrderError(
      "slot_unavailable",
      pickup.reason === "slot_gone" ? "Jam ambil ini sudah tidak tersedia. Pilih jam lain." : "Pesan untuk nanti tidak tersedia untuk cara pesan ini.",
      { scheduledFor: scheduledFor?.toISOString(), reason: pickup.reason },
    );
  }
  // Paid online first needs the merchant's own gateway account; without one the channel is paid at the
  // counter for now (effectiveTiming), so the order is kept and nothing reaches the kitchen as paid. A test
  // order is always taken at the counter and never paid (ADR-058).
  // Without a gateway, and without a till that can take the money either, the order is refused rather
  // than placed at the counter with no way to settle it (guestTiming; review 5566073407 of #201).
  const gatewayOn = !counterOnly && channel.paymentTiming === "pay_per_order" && Boolean(await getPublicGateway(db, merchantId));
  // Only a channel paid online first can do without the till.
  const tillOn = gatewayOn || (await storesTakingCounterMoney(db, merchantId, [storeId])).has(storeId);
  const guest = guestTiming(channel.paymentTiming, gatewayOn, tillOn);
  if (!test && guest === null) throw new GuestOrderError("no_payment", NO_PAYMENT_MESSAGE);
  let timing: PaymentTiming = test ? "pay_at_counter" : (guest ?? effectiveTiming(channel.paymentTiming, gatewayOn));
  // The guest chose "Bayar di kasir" (CASHAC) on a channel paid online first: always on as the fallback (owner, 13 Nov 2026),
  // allowed while the till can take the money, checked again here whatever the page showed (R-PCG-05, R-PCH-09).
  if (chosenChannel === "CASHAC" && timing === "pay_per_order") {
    // `tillOn` is always true here (the gateway is on), so the till is read again.
    if (!(await storesTakingCounterMoney(db, merchantId, [storeId])).has(storeId)) {
      throw new GuestOrderError("payment_method_unavailable", "Cara bayar ini baru saja tidak tersedia. Pilih yang lain.", { paymentChannel: chosenChannel });
    }
    timing = "pay_at_counter";
  }
  const paidOnline = timing === "pay_per_order";
  // An open bill belongs to a table; without one the guest pays at the counter.
  const onBill = timing === "open_bill" && entry.table !== null;

  const catalog = await loadCatalog(db, merchantId, storeId);
  // The store's "Jumlah maksimal per item" (#216), counted per dish over every line of the order, as
  // Counter's own orders count it (#272). Checked on every quote, save and repricing before a new
  // payment, since the page's own cap is only a convenience; an order past it is refused, never trimmed.
  const over = firstDishOverLimit(cart.items, runtime.maxQtyPerItem);
  if (over) {
    const name = catalog.dishes.get(over.dishId)?.name ?? "menu ini";
    throw new GuestOrderError("qty_limit", `Maksimal ${runtime.maxQtyPerItem} ${name} per pesanan.`, {
      dishId: over.dishId,
      qty: over.qty,
      maxQty: runtime.maxQtyPerItem,
    });
  }
  let lines: OrderLine[];
  const inputs = withLineIds(cart.items);
  try {
    lines = buildOrderLines(catalog, cart.channel, inputs, {
      offline: false,
      maxDepth: runtime.maxModifierDepth,
      allowNotes: runtime.allowItemNotes,
      // An open-price dish is sold only at the till, where a cashier types its price.
      allowOpenPrice: false,
    });
  } catch (error) {
    if (error instanceof CounterError) {
      throw new GuestOrderError(error.code === "unavailable" ? "unavailable" : "invalid_choice", error.message, error.details);
    }
    throw error;
  }
  if (orderTooBig(lines)) throw tooBig("items");
  await checkSchedules(db, catalog, lines, store.timezone, now);
  // Checked again under a lock when the order is saved; this tells the guest before they send it.
  checkStock(stockNeeded(lines, catalog), catalogStock(catalog), catalog);

  // The phone the order is saved under: the guest session's, else the one typed at checkout. Member
  // promos and per-guest limits count that same phone, so a guest cannot dodge a limit by typing another.
  const phone = member?.phone ?? cart.customerPhone ?? null;
  const [pricing, promotions] = await Promise.all([
    loadStorePricing(db, merchantId, storeId, cart.channel),
    // From the database every time the cart is priced, never from the browser (ADR-044).
    promotionsForCart(db, {
      merchantId,
      storeId,
      channel: cart.channel,
      timezone: store.timezone,
      lines,
      catalog,
      phone,
      now,
      excludeOrderId: savedOrderId,
      verifyMember,
    }),
  ]);
  const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);

  /*
   * The pricing order (ADR-044 with ADR-035's vouchers): dish promos first, at most one per line; then
   * one bill-level discount on what they left, either the member's voucher or else the biggest bill
   * promo, never both. A voucher the guest asked for replaces the bill promo even when it saves less;
   * the quote shows the difference before they send the order. Charges then follow each rule's base.
   */
  const priceWith = async (result: PromotionResult, refused: "quote" | "throw") => {
    let voucher: PricedVoucher | null = null;
    let voucherError: GuestQuote["voucherError"] = null;
    if (cart.voucherCode) {
      const priced = await priceVoucher(crmDb(db), {
        merchantId,
        storeId,
        channel: cart.channel,
        code: cart.voucherCode,
        member,
        lines,
        subtotal,
        lineDiscounts: result.lineDiscounts,
        now,
        orderId: savedOrderId,
      });
      if (priced.ok) voucher = priced.voucher;
      else if (refused === "throw") throw new GuestOrderError("voucher_unavailable", priced.message, { reason: priced.code });
      else voucherError = { code: priced.code, message: priced.message };
    }
    const kept = voucher ? withoutBillDiscount(result) : result;
    const totals = computeOrderTotals({
      lines: lines.map((line) => ({ lineTotal: line.lineTotal, taxCategoryId: line.taxCategoryId, discount: kept.lineDiscounts.get(line.id) ?? 0 })),
      discount: voucher ? voucher.discount : kept.billDiscount,
      rules: pricing.rules,
      rounding: pricing.rounding,
    });
    return { promotions: kept, voucher, voucherError, totals };
  };
  // What the order is saved and charged at: with member promos once membership was checked.
  const saved = await priceWith(promotions, onVoucherRefused);
  // What the guest is shown before sending: never member promos, so a quote reveals no membership.
  const shown = promotions.applied === promotions.unverified.applied ? saved : await priceWith(promotions.unverified, "quote");
  const totals = saved.totals;
  const voucher = saved.voucher;
  const quote: GuestQuote = {
    subtotal: shown.totals.subtotal,
    discounts: shown.promotions.applied.map((a) => ({ name: a.rule.name, amount: a.amount })),
    discountTotal: shown.totals.discountTotal,
    // A voucher takes the member bill promo's place, so that one is not promised.
    memberPromotions: shown.voucher ? promotions.memberPromotions.filter((name) => name !== promotions.memberBillPromotion) : promotions.memberPromotions,
    discount: shown.voucher ? { code: shown.voucher.code, name: shown.voucher.name, amount: shown.voucher.discount } : null,
    voucherError: shown.voucherError,
    charges: shown.totals.charges.map((c) => ({ name: c.name, amount: c.amount, isInclusive: c.isInclusive })),
    roundingAmount: shown.totals.roundingAmount,
    grandTotal: shown.totals.grandTotal,
    payment: paidOnline ? "online" : onBill ? "bill" : "counter",
    nothingDue: shown.totals.grandTotal === 0,
    minOrderAmount: channel.minOrderAmount,
    preorder: preorder
      ? { timeZone: store.timezone, slots: slots.map((slot) => ({ at: slot.at.toISOString(), date: slot.date, time: slot.time })) }
      : null,
    lineTotals: cartLineTotals(inputs, lines),
  };
  if (totals.subtotal < channel.minOrderAmount) {
    throw new GuestOrderError("below_minimum", `Minimal pesanan Rp${channel.minOrderAmount.toLocaleString("id-ID")}.`, { ...quote });
  }
  // The order mode's form, else the channel's own (ADR-038).
  const formTemplateId = entry.mode?.formTemplateId ?? channel.formTemplateId;
  // An Rp0 order has nothing to pay, so it opens no payment: Midtrans refuses Rp0, and the order would be
  // left waiting for a payment that cannot exist (#547). It is placed as an Rp0 order at the counter is,
  // straight to the kitchen and, paid in full with nothing to pay, to the POS (`posPaid`). Never `paid`:
  // no payment says so (CLAUDE.md).
  const online = paidOnline && totals.grandTotal > 0;
  return { catalog, runtime, lines, totals, quote, onBill, online, promotions: saved.promotions, voucher, schedule: pickup.schedule, formTemplateId };
}

const FORM_UNAVAILABLE = "Form pesanan cabang ini sedang bermasalah, jadi pesanan belum bisa dikirim. Minta bantuan staf.";

/**
 * The guest's answers checked against the form as it is in the database now, as the snapshot saved on
 * the order. The guest page checks the same rules first; this is the one that counts.
 */
async function checkGuestAnswers(db: Kysely<DB>, merchantId: string, templateId: string | null, answers: Record<string, string>): Promise<FormAnswer[]> {
  if (!templateId) return [];
  let fields: FormField[] | null;
  try {
    fields = await loadFormFields(db, merchantId, templateId);
  } catch (error) {
    if (!(error instanceof BrokenFormError)) throw error;
    // Fail closed: an attached form that cannot be read must not let an order through without its answers.
    console.error(`guest order refused: ${error.message}`);
    throw new GuestOrderError("form_unavailable", FORM_UNAVAILABLE);
  }
  // The channel or mode points at this merchant's form by foreign key, so a missing one is a broken setup too.
  if (!fields) {
    console.error(`guest order refused: order form ${templateId} not found for merchant ${merchantId}`);
    throw new GuestOrderError("form_unavailable", FORM_UNAVAILABLE);
  }
  try {
    return checkFormAnswers(fields, answers);
  } catch (error) {
    if (error instanceof FormRuleError) throw new GuestOrderError("invalid_form", error.message, { fieldId: error.fieldId });
    throw error;
  }
}

/**
 * The guest sent the total they were shown. It holds when the order costs exactly that, or less only
 * because member promos applied once their phone was checked at placement (ADR-044).
 */
function totalHolds(totals: OrderTotals, quote: GuestQuote, expected: number): boolean {
  return totals.grandTotal === expected || (quote.grandTotal === expected && totals.grandTotal < expected);
}

/** The Servana methods behind the payment channel the guest picked, that this store offers for this total and the gateway can take. */
async function paymentMethodsFor(
  db: Kysely<DB>,
  merchantId: string,
  storeId: string,
  channel: GuestChannel,
  paymentChannel: PaymentChannel | null,
  total: number,
  gateway: PaymentGateway,
  /** The guest's own pick inside the channel; it goes first when the store offers it, and is ignored otherwise. */
  chosen: string | null = null,
  /** The payer's number: OVO sends its payment request to it, so without one the gateway cannot start the payment. */
  phone: string | null = null,
) {
  if (!paymentChannel) throw invalid("Pilih metode pembayaran.", "paymentChannel");
  if (paymentChannel === "OVO" && !phone) throw invalid("Nomor HP wajib diisi untuk membayar dengan OVO.", "customerPhone");
  const offered = (await loadMethodOffers(db, merchantId, storeId, channel)).filter((offer) => paymentChannelOf[offer.code] === paymentChannel && gateway.canTake(offer.code));
  const codes = offered.filter((offer) => amountInRange(offer.range, total)).map((offer) => offer.code);
  // The channel is offered but no method of it takes this total: say which side, with the number, instead of "not available".
  if (!codes.length && offered.length) {
    const mins = offered.map((offer) => offer.range.min);
    const maxes = offered.map((offer) => offer.range.max);
    const min = mins.every((m) => m !== null) ? Math.min(...(mins as number[])) : null;
    const max = maxes.every((m) => m !== null) ? Math.max(...(maxes as number[])) : null;
    if (min !== null && total < min) throw failureError({ reason: "below_minimum", min }, total, offered[0].code);
    if (max !== null && total > max) throw failureError({ reason: "above_maximum", max }, total, offered[0].code);
  }
  const rows = codes.length
    ? await db
        .selectFrom("merchant_payment_methods")
        .select(["id", "payment_method_code"])
        .where("merchant_id", "=", merchantId)
        .where("payment_method_code", "in", codes)
        .execute()
    : [];
  const methods = codes.flatMap((code) => {
    const row = rows.find((r) => r.payment_method_code === code);
    return row ? [{ code, merchantPaymentMethodId: row.id }] : [];
  });
  if (!methods.length) throw new GuestOrderError("payment_method_unavailable", "Metode pembayaran ini tidak tersedia untuk pesanan ini.", { paymentChannel });
  // The guest picked a bank or a wallet: that one is first, so it is the one the gateway is asked for.
  if (chosen && !methods.some((m) => m.code === chosen)) throw new GuestOrderError("payment_method_unavailable", "Pilihan ini baru saja tidak tersedia. Pilih yang lain.", { paymentChannel });
  return chosen ? [...methods.filter((m) => m.code === chosen), ...methods.filter((m) => m.code !== chosen)] : methods;
}

/**
 * What the gateway shows the guest: each dish with its customizations, the charges added on top, and
 * the rounding. The adapter falls back to one line when these do not add up to the total.
 */
function paymentItems(lines: readonly OrderLine[], totals: OrderTotals, promotions: PromotionResult, voucher: PricedVoucher | null): PaymentLineItem[] {
  const topOf = new Map<string, string>();
  const totalOf = new Map<string, number>();
  for (const line of lines) {
    const top = line.parentId ? (topOf.get(line.parentId) ?? line.parentId) : line.id;
    topOf.set(line.id, top);
    totalOf.set(top, (totalOf.get(top) ?? 0) + line.lineTotal);
  }
  const items: PaymentLineItem[] = lines
    .filter((line) => line.depth === 0)
    .map((line) => {
      const total = totalOf.get(line.id) ?? line.lineTotal;
      return total % line.qty === 0
        ? { id: line.dishId, name: line.name, unitPriceRupiah: total / line.qty, qty: line.qty }
        : { id: line.dishId, name: line.name, unitPriceRupiah: total, qty: 1 };
    });
  for (const [index, promo] of promotions.applied.entries()) {
    items.push({ id: `promo-${index + 1}`, name: promo.rule.name, unitPriceRupiah: -promo.amount, qty: 1 });
  }
  if (voucher) items.push({ id: "voucher", name: voucher.name, unitPriceRupiah: -voucher.discount, qty: 1 });
  for (const charge of totals.charges) {
    if (!charge.isInclusive && charge.amount) items.push({ id: `charge-${charge.sequence}`, name: charge.name, unitPriceRupiah: charge.amount, qty: 1 });
  }
  if (totals.roundingAmount) items.push({ id: "rounding", name: "Pembulatan", unitPriceRupiah: totals.roundingAmount, qty: 1 });
  return items;
}

/** Refuses an order without the name or phone number the store requires (#164); a signed-in guest's number counts. */
async function checkRequiredContact(db: Kysely<DB>, storeId: string, name: string | null, phone: string | null): Promise<void> {
  const required = await guestCheckoutRules(db, storeId);
  if (required.name && !name) throw invalid("Nama wajib diisi.", "customerName");
  if (required.phone && !phone) throw invalid("Nomor HP wajib diisi.", "customerPhone");
}

/**
 * The buzzer number to save, judged by the store's setting when the order is placed, not when the page loaded:
 * off, or an order that never asks (table QR, WhatsApp, scheduled pickup), saves none and ignores what was sent;
 * required refuses a blank; a typed number must be in the store's range (ADR-098).
 */
async function resolveBuzzerNumber(db: Kysely<DB>, merchantId: string, storeId: string, input: GuestOrderInput, asks: boolean): Promise<number | null> {
  if (!asks) return null;
  const rules = await loadBuzzerRules(db, merchantId, storeId);
  if (rules.mode === "off") return null;
  const checked = checkBuzzer(input.buzzerNumber, rules.mode, rules.max);
  if (!checked.ok) throw invalid(checked.message, "buzzerNumber");
  return checked.value;
}

/** Minutes a guest has to pay: the store's setting, else the merchant's (15 by default). */
async function paymentTimeout(db: Kysely<DB>, storeId: string): Promise<number> {
  const row = await db.selectFrom("effective_store_settings").select("payment_timeout_min").where("store_id", "=", storeId).executeTakeFirst();
  return row?.payment_timeout_min ?? 15;
}

export interface PlaceGuestOrderOptions {
  providerFactory?: ProviderFactory;
  /** Where the gateway sends the guest after paying: the order's status page. */
  finishUrl?: (orderId: string) => string | null;
  /** The guest session cookie (ADR-035), for a voucher at checkout. */
  memberToken?: string | null;
  /** The test pass cookie from Studio's "Coba" (ADR-058); present means the order must be a test order. */
  testToken?: string | null;
  /**
   * An order placed from a WhatsApp conversation (ADR-090). It is saved with `source = 'whatsapp'` and its
   * number as `wa_inbound`, which is not a proven origin: a message to our number does not prove who sent
   * it (ADR-091). It is always paid at the counter here; the guest has no session, voucher or points.
   */
  whatsapp?: { asTest: boolean };
}

/**
 * Whether this checkout places a test order. Without a test cookie it is a real order. With one, the
 * pass must still be valid for this merchant and store: an expired pass is refused rather than placing
 * a real order the owner thinks is a test.
 */
async function isTestCheckout(db: Kysely<DB>, merchantId: string, storeId: string, token: string | null | undefined, now: Date): Promise<boolean> {
  if (!token) return false;
  const pass = await findTestPass(db, merchantId, token, now);
  if (!pass || pass.storeId !== storeId) {
    throw new GuestOrderError("test_expired", "Mode uji sudah berakhir atau untuk cabang lain. Buka lagi dari Studio, atau keluar dari mode uji.");
  }
  return true;
}

/** A gateway account that can take this order's payment right now, or the reason it cannot. */
async function activeGateway(db: Kysely<DB>, merchantId: string, options: PlaceGuestOrderOptions): Promise<PaymentGateway> {
  try {
    const gateway = await loadActiveGateway(db, merchantId, options.providerFactory);
    if (gateway) return gateway;
  } catch (error) {
    // A stored key that cannot be read here (PAYMENT_SECRETS_KEY missing or changed) is a setup problem.
    console.error("payment gateway could not be loaded", error);
  }
  throw new GuestOrderError("online_payment_unavailable", "Pembayaran online belum tersedia di cabang ini.");
}

const FAILURE_CODE = {
  below_minimum: "payment_below_minimum",
  above_maximum: "payment_above_maximum",
  phone_invalid: "payment_phone_invalid",
  method_unavailable: "payment_method_unavailable",
  timeout: "payment_timeout",
  refused: "payment_refused",
} as const;

/** The guest's error for a payment that could not be opened: the Indonesian message and the numbers the page needs. */
function failureError(failure: PaymentFailure, amount: number, method: string | null, extra: Record<string, unknown> = {}): GuestOrderError {
  return new GuestOrderError(FAILURE_CODE[failure.reason], paymentFailureMessage(failure, { amount, method }), { amount, method, min: failure.min, max: failure.max, ...extra });
}

/** Opens (or returns) the order's online payment, reporting a gateway failure in the guest's terms. */
async function openPayment(db: Kysely<DB>, gateway: PaymentGateway, input: Parameters<typeof startPayment>[2], now: Date): Promise<GuestPaymentSession> {
  try {
    return await startPayment(db, gateway, input, now);
  } catch (error) {
    if (error instanceof OnlinePaymentError) {
      throw error.code === "payment_in_progress"
        ? new GuestOrderError("payment_in_progress", "Pembayaran sedang disiapkan. Coba lagi sebentar lagi.", { orderId: input.orderId })
        : error.failure
          ? failureError(error.failure, input.amount, input.methods[0]?.code ?? null, { orderId: input.orderId })
          : new GuestOrderError("payment_unavailable", "Pembayaran belum bisa dibuka. Belum ada uang yang ditarik. Coba lagi.", { orderId: input.orderId });
    }
    throw error;
  }
}

/** Who is ordering, from the guest session cookie (ADR-035). */
interface GuestMember {
  phone: string;
  verified: boolean;
}

/** The guest session behind a checkout, or null without one. */
async function guestMember(db: Kysely<DB>, merchantId: string, token: string | null | undefined, now: Date): Promise<GuestMember | null> {
  const session = await readGuestSession(crmDb(db), merchantId, token, now);
  return session ? { phone: session.phone, verified: session.verified } : null;
}

interface PricedVoucher {
  code: string;
  name: string;
  discount: number;
}

/** CRM's view of the cart: one line per dish the guest added, with everything chosen under it. */
function voucherLines(
  lines: readonly OrderLine[],
  lineDiscounts: ReadonlyMap<string, number>,
): { cart: CrmCartLine[]; dishPrice: (dishId: string) => number | null } {
  const tops = lines.filter((line) => line.depth === 0);
  const topOf = new Map<string, string>();
  for (const line of [...lines].sort((a, b) => a.depth - b.depth)) topOf.set(line.id, line.parentId ? (topOf.get(line.parentId) ?? line.parentId) : line.id);
  const cart = tops.map((top) => {
    const under = lines.filter((line) => line.depth > 0 && topOf.get(line.id) === top.id);
    return {
      dishId: top.dishId,
      qty: top.qty,
      lineTotal: top.lineTotal + under.reduce((sum, line) => sum + line.lineTotal, 0),
      optionIds: under.map((line) => line.optionId).filter((id): id is string => Boolean(id)),
    };
  });
  // A free-dish voucher takes the dish's own price at this store and channel, without its extras, and
  // never more than a dish promo left of the dish's own price on that line (ADR-044).
  const dishPrice = (dishId: string) => {
    const top = tops.find((line) => line.dishId === dishId);
    if (!top) return null;
    return Math.max(0, Math.min(top.unitPrice, top.unitPrice * top.qty - (lineDiscounts.get(top.id) ?? 0)));
  };
  return { cart, dishPrice };
}

interface VoucherInput {
  merchantId: string;
  storeId: string;
  channel: string;
  code: string;
  member: GuestMember | null;
  lines: readonly OrderLine[];
  /** The cart before any discount. */
  subtotal: number;
  /** The dish promos on the cart's lines (ADR-044); the voucher takes off from what they left. */
  lineDiscounts: ReadonlyMap<string, number>;
  now: Date;
  /** The order this voucher is already held for, when pricing it again before a new payment. */
  orderId?: string | null;
}

/** The member a voucher is checked for: the guest session's number, verified by WhatsApp code. */
async function voucherContext(
  crm: CrmConn,
  input: VoucherInput,
): Promise<{ ok: true; ctx: VoucherContext } | { ok: false; code: string; message: string }> {
  if (!input.member) return { ok: false, code: "member_required", message: "Masuk dengan nomor HP dulu untuk memakai voucher." };
  const program = await readSavedProgram(crm, input.merchantId);
  if (!program?.isActive) return { ok: false, code: "program_inactive", message: "Program poin sedang tidak aktif." };
  // Every voucher needs a number verified by WhatsApp code, whatever the Studio switch says. A personal
  // voucher is the member's own (#145 blocker 2, ADR-064), and a shared code is checked against the
  // member's tier and earlier uses, which would tell a typed number's history (#365). The refusal comes
  // before anything is looked up, so it is the same for every code and every number.
  if (!input.member.verified) {
    return { ok: false, code: "verification_required", message: "Verifikasi nomor HP dengan kode WhatsApp dulu untuk memakai voucher ini." };
  }
  const customerId = await memberIdForPhone(crm, input.merchantId, input.member.phone);
  const tier = customerId
    ? await crm
        .selectFrom("crm_customers as c")
        .leftJoin("crm_tiers as t", (join) => join.onRef("t.id", "=", "c.tier_id").onRef("t.merchant_id", "=", "c.merchant_id"))
        .select("t.rank")
        .where("c.merchant_id", "=", input.merchantId)
        .where("c.id", "=", customerId)
        .executeTakeFirst()
    : undefined;
  const { cart, dishPrice } = voucherLines(input.lines, input.lineDiscounts);
  const promoted = [...input.lineDiscounts.values()].reduce((sum, amount) => sum + amount, 0);
  return {
    ok: true,
    ctx: {
      merchantId: input.merchantId,
      code: input.code,
      // A number with no member yet has no vouchers and no uses of a shared code; its member is made
      // when the order is saved. A fresh id stands in for it here, so the checks count nothing.
      customerId: customerId ?? randomUUID(),
      customerTierRank: tier?.rank ?? 0,
      storeId: input.storeId,
      channel: input.channel,
      subtotal: input.subtotal,
      discountBase: input.subtotal - promoted,
      lines: cart,
      dishPrice,
      now: input.now,
      orderId: input.orderId ?? null,
    },
  };
}

/** Checks a voucher against the cart without holding it: what the quote shows and the order is priced with. */
async function priceVoucher(
  crm: CrmConn,
  input: VoucherInput,
): Promise<{ ok: true; voucher: PricedVoucher } | { ok: false; code: string; message: string }> {
  const context = await voucherContext(crm, input);
  if (!context.ok) return context;
  const check = await checkVoucher(crm, context.ctx);
  if (!check.ok) return { ok: false, code: check.code, message: check.reason };
  return { ok: true, voucher: { code: input.code.trim().toUpperCase(), name: check.name, discount: check.discount } };
}

/** The server's total for a cart, with the same checks as placing it. Saves nothing. */
export async function quoteGuestOrder(
  db: Kysely<DB>,
  merchantSlug: string,
  entryRequest: EntryRequest,
  cart: GuestQuoteInput,
  now: Date = new Date(),
  memberToken: string | null = null,
  testToken: string | null = null,
  whatsapp: PlaceGuestOrderOptions["whatsapp"] = undefined,
): Promise<GuestQuote> {
  const merchant = await findMerchant(db, merchantSlug);
  const entry = await findEntry(db, merchant.id, entryRequest);
  checkCartStore(entry.storeId, cart.storeId);
  checkCartTable(entry.table?.id ?? null, cart.tableId);
  checkCartMode(entry.mode?.id ?? null, cart.modeId);
  if (whatsapp?.asTest || (await isTestCheckout(db, merchant.id, entry.storeId, testToken, now))) {
    // A test order is priced without member, voucher or a phone's promo limits.
    const testCart = { ...cart, voucherCode: null, customerPhone: null };
    return (await prepareGuestOrder(db, merchant.id, entry, testCart, null, now, "quote", null, false, null, true, Boolean(whatsapp))).quote;
  }
  // The guest session's number stands for the guest when there is one, as it does when the order is placed.
  const member = await guestMember(db, merchant.id, memberToken, now);
  const phone = member?.phone ?? cart.customerPhone ?? null;
  // A quote never reveals membership, but per-guest promo limits still count this phone's orders, so
  // one phone may be priced only so often (on top of the route's per-network limit).
  // A WhatsApp draft quotes on every message; its number is already limited per minute and hour by the inbound router.
  if (phone && !whatsapp && !(await consumeRate(db, "guest_quote_phone", `${merchant.id}:${phone}`, undefined, now))) {
    throw new GuestOrderError("rate_limited", "Terlalu banyak permintaan untuk nomor ini. Coba lagi sebentar lagi.");
  }
  return (await prepareGuestOrder(db, merchant.id, entry, cart, member, now, "quote", null, false, null, false, Boolean(whatsapp))).quote;
}

/**
 * Holds the member's voucher for the order, inside the order's transaction, and records it as the
 * order's discount. The hold checks the voucher again under a lock on its programme, so a quota or a
 * single-use voucher cannot be taken twice by two orders at once. A number with no member yet becomes
 * one here, so the redemption and the order's points belong to the same member.
 */
async function redeemVoucherOnOrder(
  trx: Transaction<DB>,
  input: {
    merchantId: string;
    storeId: string;
    channel: string;
    code: string;
    member: GuestMember | null;
    customerName: string | null;
    lines: readonly OrderLine[];
    subtotal: number;
    lineDiscounts: ReadonlyMap<string, number>;
    orderId: string;
    /** The voucher's own discount as the order was priced with it. */
    discount: number;
    paymentStatus: string;
    /** Minutes the order's payment runs, for an order paid online first; the voucher is held that long (ADR-062). */
    expiryMinutes: number;
    /** The order's total, with the voucher: an order that owes nothing is paid in full at once. */
    grandTotal: number;
    now: Date;
  },
): Promise<void> {
  const crm = crmDb(trx);
  const context = await voucherContext(crm, input);
  if (!context.ok) throw new GuestOrderError("voucher_unavailable", context.message, { reason: context.code });
  const phone = input.member!.phone;
  // Not `realOnly` (ADR-079): this is the member's own number, and only an unusable number finds nobody.
  const customerId =
    (await memberIdForPhone(crm, input.merchantId, phone)) ??
    (await identifyCustomer(crm, input.merchantId, { phone, name: input.customerName }, input.now))?.customerId ??
    null;
  if (!customerId) {
    if (await isPhoneErased(crm, input.merchantId, phone)) throw new GuestOrderError("voucher_unavailable", ERASED_NUMBER_MESSAGE, { reason: "number_erased" });
    throw new GuestOrderError("voucher_unavailable", "Nomor HP tidak valid untuk memakai voucher.", { reason: "no_member" });
  }
  if (input.member!.verified) await markPhoneVerified(crm, input.merchantId, phone, input.now, stampRewardOnSale(trx, input.merchantId, input.storeId));
  // Paid online first: held as long as the payment runs. Paid at the till or on the table bill: held
  // until Counter takes the money, for the store's payment timeout plus a business day at most (QA C1
  // on #607; it was committed here before, as if `pay_at_counter` were a payment). Nothing to pay:
  // paid in full now, committed below in this transaction.
  const settledNow = loyaltySettled({ paymentStatus: input.paymentStatus, grandTotal: input.grandTotal });
  const holdUntil =
    input.paymentStatus === "pending"
      ? voucherHoldUntil(new Date(input.now.getTime() + input.expiryMinutes * 60_000))
      : settledNow
        ? null
        : await tillHoldUntil(trx, input.storeId, input.now);
  const hold = await holdVoucherForOrder(crm, { ...context.ctx, customerId, orderId: input.orderId, holdUntil, now: input.now });
  if (!hold.ok) throw new GuestOrderError("voucher_unavailable", hold.reason, { reason: hold.code });
  if (hold.discount !== input.discount) {
    throw new GuestOrderError("voucher_unavailable", "Nilai voucher baru saja berubah. Periksa total baru lalu kirim lagi.", { reason: "changed" });
  }
  await trx
    .insertInto("order_discounts")
    .values({
      order_id: input.orderId,
      name: hold.name,
      code: input.code,
      amount: hold.discount,
      reason: "Voucher pelanggan",
      crm_voucher_redemption_id: hold.redemptionId!,
    })
    .execute();
  // `trx` is a transaction, narrowed to the CRM tables like crmDb does.
  if (settledNow) await settleVoucherHolds(trx as unknown as CrmTx, input.merchantId, input.orderId, "commit", input.now);
}

/**
 * A repeated checkout of an order still waiting for payment: the open payment comes back as it is.
 * When none is open (the gateway failed before the guest got a token), the cart is priced again against
 * the menu before a new payment is opened, because a cart is not a reservation.
 */
async function resumeOnlineOrder(
  db: Kysely<DB>,
  merchantId: string,
  entry: ResolvedEntry,
  orderId: string,
  input: GuestOrderInput,
  options: PlaceGuestOrderOptions,
  now: Date,
): Promise<PlacedGuestOrder> {
  const order = (await getGuestOrder(db, merchantId, orderId))!;
  if (order.status !== "pending_payment" || (order.payment?.status === "pending" && order.payment.token)) return order;
  // The voucher and promos are priced again for the new payment, not counting this order's own hold and use.
  // The slot saved on the order is checked again before a new payment opens: a pickup time that has
  // passed (or fell inside the lead time) since is refused rather than charged.
  const member = await guestMember(db, merchantId, options.memberToken, now);
  const { lines, totals, quote, online, promotions, voucher } = await prepareGuestOrder(
    db,
    merchantId,
    entry,
    input,
    member,
    now,
    "throw",
    orderId,
    true,
    order.pickup?.at ?? null,
  );
  if (!online) return order;
  if (totals.grandTotal !== order.grandTotal || !totalHolds(totals, quote, input.expectedGrandTotal)) {
    throw new GuestOrderError("price_changed", "Harga atau biaya berubah. Periksa total baru sebelum memesan.", {
      expectedGrandTotal: input.expectedGrandTotal,
      ...quote,
    });
  }
  const gateway = await activeGateway(db, merchantId, options);
  const methods = await paymentMethodsFor(db, merchantId, entry.storeId, input.channel, input.paymentChannel, totals.grandTotal, gateway, input.paymentMethod, member?.phone ?? input.customerPhone);
  await openPayment(
    db,
    gateway,
    {
      merchantId,
      storeId: entry.storeId,
      orderId,
      amount: totals.grandTotal,
      methods,
      items: paymentItems(lines, totals, promotions, voucher),
      expiryMinutes: await paymentTimeout(db, entry.storeId),
      finishUrl: options.finishUrl?.(orderId) ?? null,
      customerName: input.customerName,
      customerPhone: member?.phone ?? input.customerPhone,
    },
    now,
  );
  return (await getGuestOrder(db, merchantId, orderId))!;
}

/**
 * Places a guest order. `entryRequest` is the link the guest scanned (from the entry cookie) and
 * `options.memberToken` the guest session cookie, if any. The order is saved in one transaction together
 * with its voucher; kitchen tickets are queued after it commits, once per new order. An order paid
 * online first is saved waiting for payment and opens its payment after the commit; its voucher stays
 * held until the payment settles it (ADR-035).
 */
export async function placeGuestOrder(
  db: Kysely<DB>,
  merchantSlug: string,
  entryRequest: EntryRequest,
  input: GuestOrderInput,
  now: Date = new Date(),
  options: PlaceGuestOrderOptions = {},
): Promise<PlaceGuestOrderResult> {
  const merchant = await findMerchant(db, merchantSlug);
  const entry = await findEntry(db, merchant.id, entryRequest);
  const storeId = entry.storeId;

  // A repeat of a checkout that already went through returns that order, whatever changed since: a retry
  // after a lost answer gets its order back, even when another tab has since switched table or link.
  const repeat = await existingOrder(db, storeId, input.idempotencyKey);
  if (repeat) return { order: await resumeOnlineOrder(db, merchant.id, entry, repeat.id, input, options, now), created: false };

  const progress = { committed: false };
  try {
    return await placeNewGuestOrder(db, merchant, entry, input, now, options, progress);
  } catch (error) {
    // A twin checkout with the same key can save its order after the check above and before this one is
    // refused: its voucher is then used, a promo spent or a price changed since. Its order is the answer
    // to this checkout too, so the replay wins over the refusal (#529). Only before this call saved
    // anything: once its own order is in, a later refusal is about that order.
    if (!progress.committed && error instanceof GuestOrderError) {
      const twin = await existingOrder(db, storeId, input.idempotencyKey);
      if (twin) return { order: await resumeOnlineOrder(db, merchant.id, entry, twin.id, input, options, now), created: false };
    }
    throw error;
  }
}

/** The new-order half of placeGuestOrder, after the repeat check; `progress.committed` turns true once its transaction commits. */
async function placeNewGuestOrder(
  db: Kysely<DB>,
  merchant: Awaited<ReturnType<typeof findMerchant>>,
  entry: ResolvedEntry,
  sent: GuestOrderInput,
  now: Date,
  options: PlaceGuestOrderOptions,
  progress: { committed: boolean },
): Promise<PlaceGuestOrderResult> {
  const storeId = entry.storeId;
  // A name or number checkout does not ask for (Studio hides the field) is never kept, even if it was sent. A WhatsApp
  // order brings the number it came from, so it is not part of this.
  const asked = options.whatsapp ? null : await guestCheckoutRules(db, storeId);
  const input: GuestOrderInput = asked
    ? { ...sent, customerName: asked.showName ? sent.customerName : null, customerPhone: asked.showPhone ? sent.customerPhone : null }
    : sent;
  checkCartStore(entry.storeId, input.storeId);
  checkCartTable(entry.table?.id ?? null, input.tableId);
  checkCartMode(entry.mode?.id ?? null, input.modeId);

  const test = options.whatsapp?.asTest || (await isTestCheckout(db, merchant.id, storeId, options.testToken, now));
  // A test order has no member, voucher or promo limits by phone: CRM never hears of it (ADR-058).
  const member = test ? null : await guestMember(db, merchant.id, options.memberToken, now);
  const cart = test ? { ...input, voucherCode: null, customerPhone: null } : input;
  const { catalog, runtime, lines, totals, quote, onBill, online, promotions, voucher, schedule, formTemplateId } = await prepareGuestOrder(
    db,
    merchant.id,
    entry,
    cart,
    member,
    now,
    "throw",
    null,
    !test,
    input.scheduledFor,
    test,
    Boolean(options.whatsapp),
    input.paymentChannel,
  );
  const formAnswers = await checkGuestAnswers(db, merchant.id, formTemplateId, input.formAnswers);
  // A guest at a table is never asked for contact details (ADR-018 amendment): the table is enough. So is
  // dine in from a table QR at a counter dine-in store (#139); takeaway from it is not (`contactExempt`).
  // A test order is never contacted and keeps no number (ADR-058).
  // Either way a table QR was scanned, so the order stays a QR order, also without a table.
  const scannedTableQr = entry.table !== null || entry.tableQrAtCounter === true;
  if (!contactExempt(entry, input.channel) && !test) await checkRequiredContact(db, storeId, input.customerName, member?.phone ?? input.customerPhone);
  const buzzerNumber = await resolveBuzzerNumber(db, merchant.id, storeId, input, !contactExempt(entry, input.channel) && !options.whatsapp && !schedule);
  if (!totalHolds(totals, quote, input.expectedGrandTotal)) {
    throw new GuestOrderError("price_changed", "Harga atau biaya berubah. Periksa total baru sebelum memesan.", {
      expectedGrandTotal: input.expectedGrandTotal,
      ...quote,
    });
  }
  // Checked before anything is saved, so a guest who picked a method this store cannot take keeps their cart.
  const gateway = online ? await activeGateway(db, merchant.id, options) : null;
  const methods = gateway ? await paymentMethodsFor(db, merchant.id, storeId, input.channel, input.paymentChannel, totals.grandTotal, gateway, input.paymentMethod, member?.phone ?? input.customerPhone) : [];
  const expiryMinutes = online ? await paymentTimeout(db, storeId) : 0;

  // Guests share addresses (cafe Wi-Fi, mobile carriers), so the per-address limit is loose; this
  // caps what one store takes from the web at all, so a flood cannot bury its kitchen.
  if (!(await consumeRate(db, "guest_order_store", storeId, undefined, now))) {
    throw new GuestOrderError("rate_limited", "Cabang sedang menerima terlalu banyak pesanan online. Coba lagi sebentar lagi.");
  }

  // A signed-in guest's points and voucher go to the number they signed in with; a number typed at
  // checkout counts only without a session.
  const customerPhone = member?.phone ?? cart.customerPhone;
  // Proved by the guest's code login, or only typed (QA M1 on #610): a proven number is never replaced at
  // the till without another proof. `wa_inbound` is not a proven origin (ADR-091): no verified_at, points or voucher.
  const customerPhoneOrigin = !customerPhone ? null : options.whatsapp ? "wa_inbound" : member?.phone && member.verified ? "guest_proven" : "guest_typed";
  const paymentStatus = online ? "pending" : onBill ? "on_bill" : "pay_at_counter";
  // Paid per order at the counter: the kitchen, stock and the POS wait until Counter has it paid in full
  // (R-ORD-5-04, #442), as Counter's board asks for the money first (R-CTR-7-04). A table bill, a test
  // order and an order with nothing to pay (#534) go to the kitchen when sent.
  const awaitsPayment = !online && !onBill && !test && !nothingDue({ grandTotal: totals.grandTotal, paymentStatus });
  const orderId = randomUUID();
  let replayOf: string | null = null;
  try {
    await retryOnDeadlock(() => db.transaction().execute(async (trx) => {
      replayOf = null;
      // Checkouts with the same key wait here for each other, so a double tap that raced past the
      // first check returns the first order and never holds a voucher a second time.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`guest-order:${storeId}:${input.idempotencyKey}`}, 0))`.execute(trx);
      const earlier = await existingOrder(trx, storeId, input.idempotencyKey);
      if (earlier) {
        replayOf = earlier.id;
        return;
      }
      const date = businessDate(runtime, now);
      const number = await nextOrderNumber(trx, storeId, runtime, date);
      const sessionId = onBill ? await openTableSession(trx, storeId, entry.table!.id) : null;
      await trx
        .insertInto("orders")
        .values({
          id: orderId,
          merchant_id: merchant.id,
          store_id: storeId,
          // A table QR at a counter dine-in store stays a QR order, with no table (#139).
          source: options.whatsapp ? "whatsapp" : scannedTableQr ? "qr_table" : "web",
          channel: input.channel,
          order_mode_id: entry.mode?.id ?? null,
          order_mode_name: entry.mode?.name ?? null,
          form_answers: formAnswers.length ? JSON.stringify(formAnswers) : null,
          table_id: entry.table?.id ?? null,
          table_session_id: sessionId,
          business_date: date,
          order_no: number.orderNo,
          queue_number: number.queueNumber,
          buzzer_number: buzzerNumber,
          customer_name: input.customerName,
          customer_phone: customerPhone,
          customer_phone_origin: customerPhoneOrigin,
          notes: input.notes,
          via_robot: input.viaRobot === true,
          subtotal: totals.subtotal,
          discount_total: totals.discountTotal,
          charge_total: totals.chargeTotal,
          rounding_amount: totals.roundingAmount,
          rounding_mode: totals.roundingMode,
          grand_total: totals.grandTotal,
          status: online ? "pending_payment" : "placed",
          payment_status: paymentStatus,
          idempotency_key: input.idempotencyKey,
          placed_at: now,
          // Business date stays the day it was placed (ADR-043); the kitchen and POS wait until the release time.
          scheduled_at: schedule?.at ?? null,
          kitchen_release_at: schedule?.releaseAt ?? null,
          kitchen_awaits_payment: awaitsPayment,
          ...(test ? testOrderColumns(now) : {}),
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
      // The add-on offers this guest took at this store: the order that follows is where their sale is credited.
      if (!test) await linkAcceptedOffers(trx, { merchantId: merchant.id, storeId, orderId, impressionIds: input.offerImpressionIds ?? [] });
      if (!test) await stampOrderArm(trx, { merchantId: merchant.id, orderId, assignmentId: input.robotArmAssignmentId });
      // Locks and recounts the promos' uses, so guests checking out together cannot overrun a quota.
      // The phone is the one the order is saved under, as the promos were priced for.
      // A test order uses up no promo quota (ADR-058).
      if (!test) await claimPromotions(trx, { merchantId: merchant.id, orderId, phone: customerPhone, result: promotions });
      if (voucher) {
        await redeemVoucherOnOrder(trx, {
          merchantId: merchant.id,
          storeId,
          channel: input.channel,
          code: voucher.code,
          member,
          customerName: input.customerName,
          lines,
          subtotal: totals.subtotal,
          // The voucher is checked again on what the dish promos left, as it was priced (ADR-044).
          lineDiscounts: promotions.lineDiscounts,
          orderId,
          discount: voucher.discount,
          paymentStatus,
          expiryMinutes,
          grandTotal: totals.grandTotal,
          now,
        });
      }
      await trx
        .insertInto("order_status_history")
        .values({ order_id: orderId, to_status: online ? "pending_payment" : "placed", actor_type: "customer", note: "Servana Order", created_at: now })
        .execute();
      // Waiting for payment: no stock is held and nothing goes to the POS until the payment is verified.
      if (online) return;
      // A test order takes no stock and never reaches the POS (ADR-058); Counter and the kitchen still get it.
      if (test) return;
      // Waiting for the money at the counter: Counter's settle releases it once (counter/payments.ts).
      if (awaitsPayment) return;
      await recordGuestSaleStock(trx, storeId, lines, catalog);
      // It goes to the kitchen now, so its recipes' ingredients go too (ADR-051).
      await takeOrderIngredients(trx, merchant.id, orderId);
      if (sessionId) await recomputeTableSession(trx, sessionId);
    }));
  } catch (error) {
    // A promo ran out or was switched off while the order was being saved: nothing was saved, and the
    // guest gets the total without it.
    if (error instanceof PromotionUnavailableError) {
      const fresh = await prepareGuestOrder(db, merchant.id, entry, input, member, now, "quote");
      throw new GuestOrderError("price_changed", "Promo sudah habis atau berakhir. Periksa total baru sebelum memesan.", {
        expectedGrandTotal: input.expectedGrandTotal,
        ...fresh.quote,
      });
    }
    const code = (error as { code?: string; constraint?: string }).code;
    const constraint = (error as { constraint?: string }).constraint;
    // Another order took the same personal voucher between the check and the hold: nothing was saved,
    // and the guest is told the voucher is in use instead of getting a server error (#145).
    if (code === "23505" && constraint === "crm_voucher_redemptions_voucher_uq") {
      throw new GuestOrderError("voucher_unavailable", VOUCHER_HELD_MESSAGE, { reason: "held" });
    }
    // Another open order of the store holds the number (the unique index decides a race, so this holds without a pre-check).
    if (isBuzzerTaken(error)) throw new GuestOrderError("buzzer_taken", BUZZER_TAKEN_MESSAGE, { field: "buzzerNumber" });
    // Two taps that raced past the first check: the one that lost returns the order the other saved.
    if (code === "23505" && constraint === "orders_store_id_idempotency_key_key") {
      const winner = await existingOrder(db, storeId, input.idempotencyKey);
      if (winner) return { order: await resumeOnlineOrder(db, merchant.id, entry, winner.id, input, options, now), created: false };
    }
    throw error;
  }
  progress.committed = true;
  if (replayOf) return { order: await resumeOnlineOrder(db, merchant.id, entry, replayOf, input, options, now), created: false };

  if (gateway) {
    await openPayment(
      db,
      gateway,
      {
        merchantId: merchant.id,
        storeId,
        orderId,
        amount: totals.grandTotal,
        methods,
        items: paymentItems(lines, totals, promotions, voucher),
        expiryMinutes,
        finishUrl: options.finishUrl?.(orderId) ?? null,
        customerName: input.customerName,
        customerPhone,
      },
      now,
    );
    return { order: (await getGuestOrder(db, merchant.id, orderId))!, created: true };
  }

  // After commit, so the kitchen never prints an order that was rolled back. A failure here leaves the
  // order saved; Counter shows it and the cashier can print the ticket from there. An order waiting for
  // its payment at the counter gets its tickets when it is paid.
  if (!awaitsPayment) {
    try {
      await queueKitchenTicketsForOrder(db, storeId, orderId, now);
    } catch (error) {
      console.error(`kitchen tickets for guest order ${orderId} were not queued`, error);
    }
  }
  return { order: (await getGuestOrder(db, merchant.id, orderId))!, created: true };
}
