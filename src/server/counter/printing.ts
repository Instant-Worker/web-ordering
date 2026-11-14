import { sql, type Kysely } from "kysely";
import type { DB, Json } from "@/server/db/types";
import { tableOrderUrl } from "@/server/stores/qr";
import { requirePermission } from "./auth";
import type { CounterContext } from "./context";
import { CounterError, notFound } from "./errors";
import { getOrder, type OrderItemView, type OrderView } from "./orders";
import { takeOrderIngredients } from "@/server/costing/deduction";
import { shiftSummary } from "./shifts";
import { getTableSession } from "./tables";
import { getStoreBrand } from "@/server/brand/read";
import { getReceiptTemplate, resolveReceiptTemplate } from "@/server/receipts/store";
import { loadPrintSettings } from "@/server/printing/settings";
import { activeStations, routeToStations, stationHolders, stationsForDishes, storeHasAssignments, UNASSIGNED_TITLE, type StationRow } from "@/server/printing/stations";
import { createHash } from "node:crypto";
import { isLateTicket } from "./heartbeat";

/*
 * Printing on Servana Counter (ADR-110). The server decides which station an item goes to (read when the
 * order is made, `order_items.print_station_ids`) and which devices hold that station, and writes one
 * `print_jobs` row per station and device with the document. The device lays the document out for its
 * paper width, drives its own printer (its settings, not the server's), then reports printed or failed.
 * An item with no station goes on a "TANPA STATION" slip at the Kasir station.
 */

/**
 * Documents a device may ask for by kind. `availability_notice` is missing on purpose: the server
 * queues it when availability changes and no one requests it, so never validate stored job types
 * against this list (PRINT_DOCUMENT_KINDS and the DB check hold every type).
 */
export type PrintKind = "receipt" | "kitchen_ticket" | "bill" | "table_qr" | "shift_report" | "table_checker";

export interface PrintJobView {
  id: string;
  type: string;
  status: string;
  isReprint: boolean;
  station: StationView | null;
  /** The device that prints it; null when no device held the station, so any device that holds it may take it. */
  targetDeviceId: string | null;
  /** The "TANPA STATION" slip. */
  isUnassigned: boolean;
  document: unknown;
  createdAt: Date;
  attempts: number;
  errorCode: string | null;
  error: string | null;
  claimedByDevice: string | null;
  /** The device that asked for it; null when the server queued it (a guest's order from Servana Order). */
  requestedByDevice: string | null;
  /** A kitchen ticket not printed 10 minutes after it was queued (KSR-04): it waits for a person. Set by the queue listing only. */
  late?: boolean;
}

interface StationView {
  id: string;
  name: string;
  isCashier: boolean;
}

const stationView = (s: StationRow): StationView => ({ id: s.id, name: s.name, isCashier: s.isCashier });

/** The store's Kasir station: customer receipts, bills, table QR, shift reports and the "TANPA STATION" slip. */
async function cashierStationOf(db: Kysely<DB>, merchantId: string, storeId: string): Promise<StationRow> {
  const station = (await activeStations(db, merchantId, storeId)).find((s) => s.isCashier);
  if (!station) {
    throw new CounterError("unprocessable", "Toko ini belum punya station Kasir. Atur di Studio.", { reason: "no_station" });
  }
  return station;
}

/** Why a receipt cannot be printed in this store, or null: no Kasir station, or no device holds it. */
export async function receiptStationProblem(ctx: CounterContext): Promise<string | null> {
  const stations = await activeStations(ctx.db, ctx.device.merchantId, ctx.device.storeId);
  const cashier = stations.find((s) => s.isCashier);
  if (!cashier) return "Toko ini belum punya station Kasir. Atur di Studio.";
  const holders = await stationHolders(ctx.db, ctx.device.merchantId, ctx.device.storeId);
  return holders.get(cashier.id)?.length ? null : "Belum ada perangkat yang memegang station Kasir.";
}

/**
 * The devices that print a kitchen ticket for a station: every device that holds it (a station held by
 * two devices prints twice, on purpose). Nobody holding it: one job for nobody in particular, which a
 * device that holds the station later may take.
 */
function kitchenTargets(holders: ReadonlyMap<string, string[]>, stationId: string): (string | null)[] {
  const devices = holders.get(stationId) ?? [];
  return devices.length ? devices : [null];
}

/** The one device that prints a document someone asked for: the asking device if it holds the station, else a holder. */
function documentTarget(holders: ReadonlyMap<string, string[]>, stationId: string, askingDevice: string | null): string | null {
  const devices = holders.get(stationId) ?? [];
  return askingDevice && devices.includes(askingDevice) ? askingDevice : (devices[0] ?? null);
}

/**
 * Which station each item goes to: the stations read when its order was made; an item of an order from
 * before the snapshot is read now. Items of no station come back as `unassigned`, unless the store has
 * assigned nothing at all (then every item goes to the Kasir station).
 */
async function routeKitchenItems(
  db: Kysely<DB>,
  merchantId: string,
  storeId: string,
  items: readonly { id: string; dishId: string; stationIds: readonly string[] | null }[],
  stations: readonly StationRow[],
): Promise<{ byStation: Map<string, string[]>; unassigned: string[] }> {
  // A store that has assigned nothing yet has no "item without a station": the whole order is one ordinary
  // ticket at the Kasir station. The separate slip starts once the store assigns at least one category or dish.
  const cashier = stations.find((s) => s.isCashier);
  if (cashier && !(await storeHasAssignments(db, merchantId, storeId))) {
    return { byStation: items.length ? new Map([[cashier.id, items.map((i) => i.id)]]) : new Map(), unassigned: [] };
  }
  const unread = items.filter((i) => i.stationIds === null);
  const live = unread.length ? await stationsForDishes(db, merchantId, storeId, unread.map((i) => i.dishId)) : new Map<string, string[]>();
  return routeToStations(
    items.map((i) => ({ id: i.id, stationIds: i.stationIds ?? live.get(i.dishId) ?? [] })),
    new Set(stations.map((s) => s.id)),
  );
}

/** Who asks for a print: a Counter device and cashier, or the server itself for an order placed elsewhere. */
interface JobOrigin {
  db: Kysely<DB>;
  merchantId: string;
  storeId: string;
  deviceId: string | null;
  membershipId: string | null;
  at: Date;
}

const originOf = (ctx: CounterContext): JobOrigin => ({
  db: ctx.db,
  merchantId: ctx.device.merchantId,
  storeId: ctx.device.storeId,
  deviceId: ctx.device.id,
  membershipId: ctx.actor.membershipId,
  at: ctx.at,
});

/** Job types printed once per request of a document, as opposed to kitchen and void tickets, which print per item. */
const DOCUMENT_JOBS = new Set(["receipt", "bill", "table_qr", "shift_report", "table_checker"]);

/**
 * The same document, word for word, for the same station and device, not printed yet: a double tap, two tills
 * asking at once, or a retry that lost its idempotency key. A document whose content changed (a bill
 * after a payment) is a new paper and queues normally. Printing it again would put two identical papers
 * out, so the request gets the job that is already waiting. Kitchen tickets need no check: each item
 * is taken once (`kitchen_printed_at`). Runs in the command's transaction; the advisory lock makes two
 * requests for the same document wait for each other instead of both inserting.
 */
async function waitingTwin(
  origin: JobOrigin,
  station: StationRow,
  targetDeviceId: string | null,
  values: { type: string; orderId?: string; tableSessionId?: string; tableId?: string; shiftId?: string; isReprint: boolean; document: unknown },
): Promise<PrintJobView | null> {
  // A kitchen reprint is a whole ticket asked for by a person, like a document: a double tap must not
  // send two. A first kitchen ticket is guarded per item instead (`kitchen_printed_at`).
  if (!DOCUMENT_JOBS.has(values.type) && !(values.type === "kitchen_ticket" && values.isReprint)) return null;
  const key = [values.type, values.orderId, values.tableSessionId, values.tableId, values.shiftId, station.id, targetDeviceId, values.isReprint].join("|");
  await sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`.execute(origin.db);
  const match = (column: "order_id" | "table_session_id" | "table_id" | "shift_id", value: string | undefined) =>
    (qb: JobQuery) => (value ? qb.where(`j.${column}`, "=", value) : qb.where(`j.${column}`, "is", null));
  const [twin] = await jobViews(origin, (qb) =>
    [match("order_id", values.orderId), match("table_session_id", values.tableSessionId), match("table_id", values.tableId), match("shift_id", values.shiftId)]
      .reduce((q, f) => f(q), qb)
      .where("j.type", "=", values.type)
      .where("j.station_id", "=", station.id)
      .where((eb) => (targetDeviceId ? eb("j.target_device_id", "=", targetDeviceId) : eb("j.target_device_id", "is", null)))
      .where("j.is_reprint", "=", values.isReprint)
      .where("j.status", "in", ["queued", "printing", "failed"])
      .where(sql<boolean>`j.document = ${JSON.stringify(values.document)}::jsonb`)
      .orderBy("j.created_at", "desc")
      .limit(1),
  );
  return twin ?? null;
}

async function insertJob(
  ctx: CounterContext | JobOrigin,
  station: StationRow,
  targetDeviceId: string | null,
  values: {
    type: string;
    orderId?: string;
    tableSessionId?: string;
    tableId?: string;
    shiftId?: string;
    isReprint: boolean;
    document: unknown;
    /** The top-level items a kitchen ticket carries: printing it marks them sent (`kitchen_sent_at`, 0077). */
    orderItemIds?: readonly string[];
    /** The same key for the same station and device gives the same job, not a second one. */
    dedupeKey?: string;
    isUnassigned?: boolean;
  },
): Promise<PrintJobView> {
  const origin = "device" in ctx ? originOf(ctx) : ctx;
  const waiting = await waitingTwin(origin, station, targetDeviceId, values);
  if (waiting) return waiting;
  const job = await origin.db
    .insertInto("print_jobs")
    .values({
      store_id: origin.storeId,
      station_id: station.id,
      target_device_id: targetDeviceId,
      type: values.type,
      order_id: values.orderId ?? null,
      table_session_id: values.tableSessionId ?? null,
      table_id: values.tableId ?? null,
      shift_id: values.shiftId ?? null,
      order_item_ids: values.orderItemIds ? [...values.orderItemIds] : null,
      is_reprint: values.isReprint,
      is_unassigned: values.isUnassigned ?? false,
      dedupe_key: values.dedupeKey ?? null,
      requested_by: origin.membershipId,
      device_id: origin.deviceId,
      document: JSON.stringify(values.document) as unknown as Json,
      created_at: origin.at,
    })
    .onConflict((oc) => oc.doNothing())
    .returning(["id", "status", "created_at"])
    .executeTakeFirst();
  if (!job) {
    // The same send again: the job that is already there.
    const [existing] = await jobViews(origin, (qb) =>
      qb
        .where("j.station_id", "=", station.id)
        .where("j.dedupe_key", "=", values.dedupeKey!)
        .where((eb) => (targetDeviceId ? eb("j.target_device_id", "=", targetDeviceId) : eb("j.target_device_id", "is", null))),
    );
    return existing;
  }
  return {
    id: job.id,
    type: values.type,
    status: job.status,
    isReprint: values.isReprint,
    station: stationView(station),
    targetDeviceId,
    isUnassigned: values.isUnassigned ?? false,
    document: values.document,
    createdAt: job.created_at,
    attempts: 0,
    errorCode: null,
    error: null,
    claimedByDevice: null,
    requestedByDevice: origin.deviceId,
  };
}

async function header(ctx: CounterContext) {
  const row = await ctx.db
    .selectFrom("stores as s")
    .innerJoin("merchants as m", "m.id", "s.merchant_id")
    .innerJoin("merchant_settings as ms", "ms.merchant_id", "m.id")
    .leftJoin("store_settings as ss", "ss.store_id", "s.id")
    .select(["m.name as merchant", "s.name as store", "s.address", "s.phone", sql<string | null>`coalesce(ss.receipt_footer, ms.receipt_footer)`.as("footer")])
    .where("s.id", "=", ctx.device.storeId)
    .executeTakeFirstOrThrow();
  const brand = await getStoreBrand(ctx.db, ctx.device.merchantId, ctx.device.storeId);
  return {
    merchantName: brand?.name ?? row.merchant,
    storeName: row.store,
    address: row.address,
    phone: row.phone,
    footer: row.footer,
    // Printed above the store details; the logo is already a black-and-white bitmap (ADR-023).
    logoUrl: brand?.receiptLogoUrl ?? null,
    headerText: brand?.receiptHeader ?? null,
    instagram: brand?.instagram ?? null,
    tagline: brand?.tagline ?? null,
    tiktok: brand?.tiktok ?? null,
    whatsapp: brand?.whatsapp ? `0${brand.whatsapp.slice(2)}` : null,
    website: brand?.websiteUrl ? brand.websiteUrl.replace(/^https:\/\//, "").replace(/\/$/, "") : null,
  };
}

const itemLines = (items: readonly OrderItemView[]): unknown[] =>
  items
    .filter((item) => !item.voided)
    .map((item) => ({
      qty: item.qty,
      name: item.name,
      unitPrice: item.unitPrice,
      lineTotal: item.lineTotal,
      note: item.note,
      options: itemLines(item.options),
    }));

const kitchenLines = (items: readonly OrderItemView[], parentQty = 1): unknown[] =>
  items.map((item) => ({ qty: item.qty / parentQty, name: item.name, note: item.note, options: kitchenLines(item.options, item.qty) }));

async function paymentNames(db: Kysely<DB>): Promise<Map<string, string>> {
  const rows = await db.selectFrom("payment_methods").select(["code", "display_name"]).execute();
  return new Map(rows.map((r) => [r.code, r.display_name]));
}

async function cashierName(db: Kysely<DB>, membershipId: string | null): Promise<string | null> {
  if (!membershipId) return null;
  const row = await db
    .selectFrom("memberships as m")
    .innerJoin("users as u", "u.id", "m.user_id")
    .select("u.full_name")
    .where("m.id", "=", membershipId)
    .executeTakeFirst();
  return row?.full_name ?? null;
}

async function receiptDocument(ctx: CounterContext, order: OrderView, reprint: boolean) {
  const names = await paymentNames(ctx.db);
  const store = await header(ctx);
  // The merchant's receipt design travels with the job, so a reprint looks like the paper it replaces.
  const { blocks } = await getReceiptTemplate(ctx.db, ctx.device.merchantId);
  const template = await resolveReceiptTemplate(ctx.db, ctx.device.merchantId, blocks, store.logoUrl);
  return {
    kind: "receipt",
    ...store,
    template,
    reprint,
    orderNo: order.orderNo,
    queueNumber: order.queueNumber,
    buzzerNumber: order.buzzerNumber,
    channel: order.channel,
    tableCode: order.table?.code ?? null,
    customerName: order.customerName,
    modeName: order.modeName,
    formAnswers: order.formAnswers,
    cashier: await cashierName(ctx.db, order.createdBy),
    placedAt: order.placedAt,
    items: itemLines(order.items),
    subtotal: order.subtotal,
    discounts: order.discounts.map((d) => ({ name: d.name, amount: d.amount })),
    charges: order.charges.map((c) => ({ name: c.name, amount: c.amount, isInclusive: c.isInclusive })),
    roundingAmount: order.roundingAmount,
    grandTotal: order.grandTotal,
    // The order's own money only: on a table bill the view also lists the bill's payments, which
    // belong on the bill document, not under one order's total (review of #236).
    payments: order.payments
      .filter((p) => p.status === "paid" && p.orderId === order.id)
      .map((p) => ({ method: names.get(p.method) ?? p.method, amount: p.amount, tendered: p.tendered, change: p.change, referenceNo: p.referenceNo })),
    paidTotal: order.paidTotal,
    outstanding: order.outstanding,
    // A reprint of a cancelled order says so, and what went back, so the paper adds up (review of #312).
    ...(order.status === "cancelled"
      ? {
          cancelled: true,
          refunds: (order.refunds ?? []).map((r) => ({ method: names.get(r.method) ?? r.method, amount: r.amount, pending: r.status === "pending" })),
        }
      : {}),
  };
}

/** Kitchen tickets for items not printed yet (or all live items on a reprint), one per kitchen station and device. */
export async function printKitchenTickets(ctx: CounterContext, input: { orderId: string; reprint?: boolean }) {
  return kitchenTickets(originOf(ctx), input.orderId, Boolean(input.reprint));
}

/**
 * Queues the kitchen tickets of an order placed without a Counter device (Servana Order, a partner app),
 * in its own transaction. Counter devices at the store hear about the jobs at once (ADR-027) and print
 * them. Safe to call again for the same order: items already sent to the kitchen are not sent twice.
 */
export async function queueKitchenTicketsForOrder(db: Kysely<DB>, storeId: string, orderId: string, at: Date = new Date()) {
  return db.transaction().execute(async (trx) =>
    kitchenTickets({ db: trx, merchantId: await storeMerchantId(trx, storeId), storeId, deviceId: null, membershipId: null, at }, orderId, false),
  );
}

/**
 * Statuses and payment states that let the kitchen start: paid, paid by an aggregator, open bill,
 * pay at counter, and partly refunded (still a sale). A full refund is not. `sent_to_pos` and
 * `pos_failed` stay for old orders (ADR-102).
 */
const KITCHEN_PAYMENT = ["paid", "paid_by_partner", "on_bill", "pay_at_counter", "partially_refunded"];
const KITCHEN_NEVER_STATUS = ["cancelled", "expired", "refunded"];
const KITCHEN_ORDER_STATUS = ["placed", "sent_to_pos", "pos_failed", "preparing", "ready", "completed"];

/**
 * Queues the kitchen tickets of scheduled orders whose release time has come (ADR-043), once each: the
 * order is claimed (`kitchen_released_at`) in the same transaction that queues its tickets, so a
 * repeat or a parallel tick prints nothing twice, and a failure leaves it for the next tick. Only
 * orders that may reach the kitchen are taken: an unpaid paid-first order waits for its payment.
 */
export async function releaseScheduledKitchenTickets(db: Kysely<DB>, now: Date = new Date(), limit = 50) {
  const due = await db
    .selectFrom("orders")
    .select(["id", "store_id", "merchant_id"])
    .where("kitchen_release_at", "<=", now)
    .where("kitchen_released_at", "is", null)
    .where("status", "in", KITCHEN_ORDER_STATUS)
    .where("payment_status", "in", KITCHEN_PAYMENT)
    // A guest order paid at the counter and not paid yet (#442) waits for its payment, which releases it.
    .where("kitchen_awaits_payment", "=", false)
    .orderBy("kitchen_release_at")
    .limit(limit)
    .execute();
  const released: string[] = [];
  const errors: { orderId: string; message: string }[] = [];
  for (const order of due) {
    try {
      await db.transaction().execute(async (trx) => {
        const claimed = await trx
          .updateTable("orders")
          .set({ kitchen_released_at: now })
          .where("id", "=", order.id)
          .where("kitchen_released_at", "is", null)
          .where("kitchen_awaits_payment", "=", false)
          // The list above was read before this transaction: an order cancelled since takes no ingredients and prints nothing.
          .where("status", "in", KITCHEN_ORDER_STATUS)
          .where("payment_status", "in", KITCHEN_PAYMENT)
          .returning("id")
          .executeTakeFirst();
        if (!claimed) return;
        // Released to the kitchen now, so its recipes' ingredients go now, at today's prices (ADR-051).
        await takeOrderIngredients(trx, order.merchant_id, order.id);
        await kitchenTickets({ db: trx, merchantId: order.merchant_id, storeId: order.store_id, deviceId: null, membershipId: null, at: now }, order.id, false);
        released.push(order.id);
      });
    } catch (error) {
      errors.push({ orderId: order.id, message: (error as Error).message });
    }
  }
  return { released, errors };
}

async function kitchenTickets(origin: JobOrigin, orderId: string, reprint: boolean) {
  // The wall clock for `today`: origin.at is the device clock of an offline command, and a ticket
  // does not print the day label anyway.
  const order = await getOrder(origin.db, origin.storeId, orderId);
  // A scheduled order's first tickets wait for its release time (ADR-043), and a guest order paid at
  // the counter's for its payment (#442); a reprint ("Cetak ulang dapur") is a person's call.
  const held = await origin.db.selectFrom("orders").select(["kitchen_release_at", "kitchen_awaits_payment"]).where("id", "=", order.id).executeTakeFirstOrThrow();
  // A guest order paid at the counter reaches the kitchen only once it is paid (#442), so not through a
  // reprint either: that would give the kitchen its first ticket for food nobody paid for (#523). The flag
  // is the one `releaseAwaitingKitchen` clears when the settling payment lands.
  // An ended order first: a cancelled or expired one can take no payment, so "Terima bayar dulu" would
  // send the cashier nowhere, and its kitchen has nothing to cook (#534).
  if (reprint && (order.status === "cancelled" || order.status === "expired")) {
    throw new CounterError("invalid_state", order.status === "cancelled" ? "Pesanan ini sudah batal." : "Pesanan ini sudah kedaluwarsa.", { reason: "closed", status: order.status });
  }
  if (reprint && held.kitchen_awaits_payment) {
    throw new CounterError("invalid_state", "Pesanan ini masuk dapur setelah lunas. Terima bayar dulu.", { reason: "awaits_payment" });
  }
  if (!reprint) {
    // A first send never goes out for an order that ended or still waits for its online payment: the automatic
    // paths (a verified payment, the schedule tick) run after a commit, and the order may have been cancelled since.
    if (KITCHEN_NEVER_STATUS.includes(order.status) || (order.status === "pending_payment" && order.paymentStatus === "pending")) {
      return { jobs: [] as PrintJobView[], unassignedItemIds: [] as string[], unroutedItemIds: [] as string[], heldUntil: null };
    }
    if (held.kitchen_awaits_payment) return { jobs: [] as PrintJobView[], unassignedItemIds: [] as string[], unroutedItemIds: [] as string[], heldUntil: null };
    if (held.kitchen_release_at && held.kitchen_release_at.getTime() > origin.at.getTime()) {
      return { jobs: [] as PrintJobView[], unassignedItemIds: [] as string[], unroutedItemIds: [] as string[], heldUntil: held.kitchen_release_at };
    }
  }
  const printed = await origin.db
    .selectFrom("order_items")
    .select(["id", "kitchen_printed_at", "print_station_ids"])
    .where("order_id", "=", order.id)
    .where("depth", "=", 0)
    .execute();
  const wanted = order.items.filter((item) => !item.voided && (reprint || !printed.find((p) => p.id === item.id)?.kitchen_printed_at));
  const stations = await activeStations(origin.db, origin.merchantId, origin.storeId);
  const { byStation, unassigned } = await routeKitchenItems(
    origin.db,
    origin.merchantId,
    origin.storeId,
    wanted.map((item) => ({ id: item.id, dishId: item.dishId, stationIds: printed.find((p) => p.id === item.id)?.print_station_ids ?? null })),
    stations,
  );
  // Items of no station print on the "TANPA STATION" slip at the Kasir station. A store with no Kasir
  // station has nowhere to put them: they are left, and told back, not marked sent.
  const cashier = stations.find((s) => s.isCashier) ?? null;
  const slipItems = cashier ? unassigned : [];
  let routed = [...new Set([...byStation.values()].flat().concat(slipItems))];

  if (!reprint && routed.length) {
    // Taking the items and marking them sent is one statement: when two requests for the same order
    // race (the cashier and the web checkout), the second finds them taken and prints nothing.
    const taken = await origin.db
      .updateTable("order_items")
      .set({ kitchen_printed_at: origin.at })
      .where("order_id", "=", order.id)
      .where("id", "in", routed)
      .where("depth", "=", 0)
      .where("kitchen_printed_at", "is", null)
      .returning("id")
      .execute();
    const ids = new Set(taken.map((row) => row.id));
    routed = routed.filter((id) => ids.has(id));
  } else if (reprint && routed.length) {
    // "Cetak ulang dapur" for an item that never had a ticket gives it its first one, and the
    // cashier's own print counts as sent at once (#363, PM decision): a void or cancel after it needs
    // `order.void` or a PIN. An item whose first ticket is only queued is marked when a ticket prints.
    await origin.db
      .updateTable("order_items")
      .set({ kitchen_printed_at: origin.at, kitchen_sent_at: origin.at })
      .where("order_id", "=", order.id)
      .where("id", "in", routed)
      .where("depth", "=", 0)
      .where("kitchen_printed_at", "is", null)
      .execute();
  }
  const sending = new Set(routed);
  const holders = await stationHolders(origin.db, origin.merchantId, origin.storeId);
  // The Table Checker rides on the first kitchen send of a table order (#122).
  const checker = !reprint && sending.size && order.table && cashier ? await firstTableChecker(origin, order, cashier, holders) : null;

  const ticket = (station: string, items: readonly OrderItemView[], unassignedSlip: boolean) => ({
    kind: "kitchen_ticket",
    station,
    ...(unassignedSlip ? { unassigned: true } : {}),
    reprint,
    orderNo: order.orderNo,
    queueNumber: order.queueNumber,
    buzzerNumber: order.buzzerNumber,
    channel: order.channel,
    tableCode: order.table?.code ?? null,
    customerName: order.customerName,
    modeName: order.modeName,
    formAnswers: order.formAnswers,
    placedAt: order.placedAt,
    orderNote: ticketNote(order),
    items: kitchenLines(items.map((item) => ({ ...item, options: item.options.filter((o) => !o.voided) }))),
  });
  // A first send is one job per station and device however often it is asked for; a reprint is a
  // person's call and always makes a new one.
  const keyOf = (stationId: string, ids: readonly string[]) =>
    reprint ? undefined : `kitchen:${order.id}:${stationId}:${createHash("sha1").update([...ids].sort().join(",")).digest("hex")}`;

  const jobs: PrintJobView[] = [];
  for (const station of stations) {
    const items = wanted.filter((item) => byStation.get(station.id)?.includes(item.id) && sending.has(item.id));
    if (!items.length) continue;
    const ids = items.map((item) => item.id);
    for (const device of kitchenTargets(holders, station.id)) {
      jobs.push(
        await insertJob(origin, station, device, {
          type: "kitchen_ticket",
          orderId: order.id,
          orderItemIds: ids,
          isReprint: reprint,
          dedupeKey: keyOf(station.id, ids),
          document: ticket(station.name, items, false),
        }),
      );
    }
  }
  const slip = wanted.filter((item) => slipItems.includes(item.id) && sending.has(item.id));
  if (cashier && slip.length) {
    const ids = slip.map((item) => item.id);
    for (const device of kitchenTargets(holders, cashier.id)) {
      jobs.push(
        await insertJob(origin, cashier, device, {
          type: "kitchen_ticket",
          orderId: order.id,
          orderItemIds: ids,
          isReprint: reprint,
          isUnassigned: true,
          dedupeKey: keyOf(`${cashier.id}:unassigned`, ids),
          document: ticket(UNASSIGNED_TITLE, slip, true),
        }),
      );
    }
  }
  if (checker) jobs.push(checker);
  return {
    jobs,
    unassignedItemIds: slip.map((item) => item.id),
    unroutedItemIds: cashier ? [] : unassigned,
    heldUntil: null,
  };
}

async function storeMerchantId(db: Kysely<DB>, storeId: string): Promise<string> {
  return (await db.selectFrom("stores").select("merchant_id").where("id", "=", storeId).executeTakeFirstOrThrow()).merchant_id;
}

/** The order note on kitchen paper; a test order (ADR-058) says so first, so the kitchen knows. */
function ticketNote(order: Pick<OrderView, "notes" | "isTest">): string | null {
  return order.isTest ? ["PESANAN UJI", order.notes].filter(Boolean).join(" · ") : order.notes;
}

function tableCheckerDocument(order: OrderView, reprint: boolean) {
  return {
    kind: "table_checker",
    reprint,
    orderNo: order.orderNo,
    queueNumber: order.queueNumber,
    tableCode: order.table!.code,
    customerName: order.customerName,
    placedAt: order.placedAt,
    orderNote: ticketNote(order),
    items: kitchenLines(order.items.filter((item) => !item.voided).map((item) => ({ ...item, options: item.options.filter((o) => !o.voided) }))),
  };
}

/**
 * The one automatic Table Checker of a table order, when the store prints them. Each order gets one:
 * the advisory lock makes two sends of the same order wait for each other, and the second finds the
 * first job. A reprint is asked for by a person (`print.document`).
 */
async function firstTableChecker(origin: JobOrigin, order: OrderView, cashier: StationRow, holders: ReadonlyMap<string, string[]>): Promise<PrintJobView | null> {
  const { tableChecker } = await loadPrintSettings(origin.db, origin.merchantId, origin.storeId);
  if (!tableChecker) return null;
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`table_checker|${order.id}`}))`.execute(origin.db);
  const earlier = await origin.db
    .selectFrom("print_jobs")
    .select("id")
    .where("store_id", "=", origin.storeId)
    .where("order_id", "=", order.id)
    .where("type", "=", "table_checker")
    .where("is_reprint", "=", false)
    .executeTakeFirst();
  if (earlier) return null;
  return insertJob(origin, cashier, documentTarget(holders, cashier.id, origin.deviceId), {
    type: "table_checker",
    orderId: order.id,
    isReprint: false,
    document: tableCheckerDocument(order, false),
  });
}

/**
 * Notices for a dish marked sold out or available again at one store (#122), when the store prints
 * them: one per kitchen station (every station but Kasir) and device that holds it, or at the Kasir
 * station when the store has no other.
 * `changes` holds only the channels whose availability really changed; none means no paper.
 */
export async function queueAvailabilityNotices(
  db: Kysely<DB>,
  input: {
    merchantId: string;
    storeId: string;
    dishName: string;
    changes: readonly { channel: string; isAvailable: boolean }[];
    /** Every channel of the store, so a change on all of them names none. */
    storeChannels: readonly string[];
    membershipId: string | null;
    deviceId: string | null;
    via: "counter" | "studio";
    at: Date;
  },
): Promise<PrintJobView[]> {
  if (!input.changes.length) return [];
  const store = await db.selectFrom("stores").select("name").where("id", "=", input.storeId).where("merchant_id", "=", input.merchantId).executeTakeFirst();
  if (!store) throw notFound("Toko");
  if (!(await loadPrintSettings(db, input.merchantId, input.storeId)).soldOutNotice) return [];
  const stations = await activeStations(db, input.merchantId, input.storeId);
  const kitchen = stations.filter((s) => !s.isCashier);
  const targets = kitchen.length ? kitchen : stations.filter((s) => s.isCashier);
  const holders = await stationHolders(db, input.merchantId, input.storeId);
  const origin: JobOrigin = { db, merchantId: input.merchantId, storeId: input.storeId, deviceId: input.deviceId, membershipId: input.membershipId, at: input.at };
  const changedBy = await cashierName(db, input.membershipId);
  const jobs: PrintJobView[] = [];
  for (const available of [false, true]) {
    const channels = input.changes.filter((c) => c.isAvailable === available).map((c) => c.channel);
    if (!channels.length) continue;
    const all = input.storeChannels.every((c) => channels.includes(c));
    const document = {
      kind: "availability_notice",
      available,
      dishName: input.dishName,
      storeName: store.name,
      channels: all ? null : channels,
      changedAt: input.at.toISOString(),
      changedBy,
      via: input.via,
    };
    for (const station of targets) {
      for (const device of kitchenTargets(holders, station.id)) {
        jobs.push(await insertJob(origin, station, device, { type: "availability_notice", isReprint: false, document }));
      }
    }
  }
  return jobs;
}

/** Locks an order's kitchen tickets that a void may lay out again, before the void writes its items. */
export async function lockKitchenTicketsOf(ctx: CounterContext, orderId: string) {
  await ctx.db
    .selectFrom("print_jobs")
    .select("id")
    .where("store_id", "=", ctx.device.storeId)
    .where("order_id", "=", orderId)
    .where("type", "=", "kitchen_ticket")
    .where("status", "in", ["queued", "failed"])
    .orderBy("id")
    .forUpdate()
    .execute();
}

/**
 * After a void or a cancel, a kitchen ticket that is still only queued, or failed and waiting for the
 * spooler's retry, is laid out again from the order as it is now, so it never prints a voided line or a
 * voided part of one; a ticket left with no line is cancelled. This runs in the void's transaction. A
 * queued ticket never reached the kitchen, so the cashier is not asked "sudah dibuat?" and the
 * ingredients come back (#420); without this the ticket would still print the food. A ticket that names
 * no items (before 0077) is left as it is.
 *
 * Lock order: a claim locks the job and then its 0077 trigger writes `order_items`. A void writes
 * `order_items` before it gets here, so the void and cancel commands take these jobs' locks first, with
 * `lockKitchenTicketsOf`, before they touch any item; otherwise the two would deadlock. Each write here
 * also names the statuses it may change, so a ticket claimed before the lock is left to print, and it
 * gets a void ticket below. A ticket already `printing` keeps its document on purpose: the device that
 * claimed it holds the lease and may be printing it now, so the server cannot take a line back out, and
 * `kitchenHad` counts it, so the void ticket follows it to the kitchen (review 5578922455 of #502).
 *
 * Returns the voided rows the kitchen still has to hear about: a row whose line the kitchen never got
 * (not sent, and no ticket naming it beyond queued or cancelled) gets no void ticket.
 */
export async function withdrawVoidedKitchenLines(ctx: CounterContext, input: { orderId: string; voidedItemIds: readonly string[] }) {
  const queued = await ctx.db
    .selectFrom("print_jobs")
    .select(["id", "order_item_ids"])
    .where("store_id", "=", ctx.device.storeId)
    .where("order_id", "=", input.orderId)
    .where("type", "=", "kitchen_ticket")
    // A failed ticket is retried by the spooler on its own, so it is laid out again too.
    .where("status", "in", ["queued", "failed"])
    .execute();
  if (queued.some((job) => job.order_item_ids?.length)) {
    const order = await getOrder(ctx.db, ctx.device.storeId, input.orderId, ctx.now);
    for (const job of queued) {
      if (!job.order_item_ids?.length) continue;
      const ids = job.order_item_ids;
      const items = order.items.filter((item) => ids.includes(item.id) && !item.voided);
      if (!items.length) {
        await ctx.db
          .updateTable("print_jobs")
          .set({ status: "cancelled", resolution: "cancel", claim_expires_at: null, resolved_by: ctx.actor.membershipId, resolved_at: ctx.at })
          .where("id", "=", job.id)
          .where("status", "in", ["queued", "failed"])
          .execute();
        continue;
      }
      const lines = kitchenLines(items.map((item) => ({ ...item, options: item.options.filter((o) => !o.voided) })));
      await ctx.db
        .updateTable("print_jobs")
        .set({
          order_item_ids: items.map((item) => item.id),
          document: sql<Json>`jsonb_set(document, '{items}', ${JSON.stringify(lines)}::jsonb)`,
        })
        .where("id", "=", job.id)
        .where("status", "in", ["queued", "failed"])
        .execute();
    }
  }

  if (!input.voidedItemIds.length) return [];
  // A part voided off a line is a copy of it; whether the kitchen had it is a question about the line.
  const events = await ctx.db
    .selectFrom("order_item_voids")
    .select(["order_item_id", "source_item_id"])
    .where("order_id", "=", input.orderId)
    .where("order_item_id", "in", [...input.voidedItemIds])
    .execute();
  const lineOf = new Map(events.map((e) => [e.order_item_id, e.source_item_id ?? e.order_item_id]));
  const lineIds = [...new Set(lineOf.values())];
  if (!lineIds.length) return [...input.voidedItemIds];
  const sentLines = await ctx.db
    .selectFrom("order_items")
    .select(["id", "kitchen_sent_at"])
    .where("id", "in", lineIds)
    .execute();
  const tickets = await ctx.db
    .selectFrom("print_jobs")
    .select(["status", "order_item_ids"])
    .where("store_id", "=", ctx.device.storeId)
    .where("order_id", "=", input.orderId)
    .where("type", "=", "kitchen_ticket")
    .where("status", "!=", "cancelled")
    .execute();
  // A ticket that names no items may carry any line, and it was not laid out again, so it counts even queued.
  const kitchenHad = (lineId: string) =>
    Boolean(sentLines.find((row) => row.id === lineId)?.kitchen_sent_at) ||
    tickets.some((job) => (!job.order_item_ids?.length ? true : job.status !== "queued" && job.order_item_ids.includes(lineId)));
  return input.voidedItemIds.filter((id) => {
    const lineId = lineOf.get(id);
    return lineId === undefined || kitchenHad(lineId);
  });
}

/** Tells each kitchen station that already had the items that they were voided. */
export async function printVoidTickets(ctx: CounterContext, input: { orderId: string; itemIds: string[]; reason: string }) {
  const order = await getOrder(ctx.db, ctx.device.storeId, input.orderId, ctx.now);
  const printedRows = await ctx.db
    .selectFrom("order_items")
    .select(["id", "print_station_ids"])
    .where("order_id", "=", order.id)
    .where("id", "in", input.itemIds.length ? input.itemIds : ["00000000-0000-0000-0000-000000000000"])
    .where("kitchen_printed_at", "is not", null)
    .execute();
  const items = order.items.filter((item) => printedRows.some((row) => row.id === item.id));
  const stations = await activeStations(ctx.db, ctx.device.merchantId, ctx.device.storeId);
  const { byStation, unassigned } = await routeKitchenItems(
    ctx.db,
    ctx.device.merchantId,
    ctx.device.storeId,
    items.map((item) => ({ id: item.id, dishId: item.dishId, stationIds: printedRows.find((row) => row.id === item.id)?.print_station_ids ?? null })),
    stations,
  );
  const cashier = stations.find((s) => s.isCashier) ?? null;
  const holders = await stationHolders(ctx.db, ctx.device.merchantId, ctx.device.storeId);
  const jobs: PrintJobView[] = [];
  const voidDocument = (title: string | null, ids: readonly string[]) => ({
    kind: "void_ticket",
    ...(title ? { station: title, unassigned: true } : {}),
    reprint: false,
    orderNo: order.orderNo,
    tableCode: order.table?.code ?? null,
    reason: input.reason,
    voidedBy: ctx.actor.fullName,
    items: kitchenLines(items.filter((item) => ids.includes(item.id))),
  });
  for (const station of stations) {
    const ids = byStation.get(station.id);
    if (!ids?.length) continue;
    for (const device of kitchenTargets(holders, station.id)) {
      jobs.push(await insertJob(ctx, station, device, { type: "void_ticket", orderId: order.id, isReprint: false, document: voidDocument(null, ids) }));
    }
  }
  // An item that went on the "TANPA STATION" slip is taken off at the same place.
  if (cashier && unassigned.length) {
    for (const device of kitchenTargets(holders, cashier.id)) {
      jobs.push(
        await insertJob(ctx, cashier, device, {
          type: "void_ticket",
          orderId: order.id,
          isReprint: false,
          isUnassigned: true,
          document: voidDocument(UNASSIGNED_TITLE, unassigned),
        }),
      );
    }
  }
  return jobs;
}

/** Where a document someone asked for prints: the Kasir station, on this device if it holds it, else on a device that does. */
async function documentStation(ctx: CounterContext): Promise<[StationRow, string | null]> {
  const station = await cashierStationOf(ctx.db, ctx.device.merchantId, ctx.device.storeId);
  const holders = await stationHolders(ctx.db, ctx.device.merchantId, ctx.device.storeId);
  return [station, documentTarget(holders, station.id, ctx.device.id)];
}

export async function printDocument(
  ctx: CounterContext,
  input: { kind: Exclude<PrintKind, "kitchen_ticket">; orderId?: string; tableSessionId?: string; tableId?: string; shiftId?: string; reprint?: boolean },
): Promise<PrintJobView> {
  const reprint = Boolean(input.reprint);
  const need = (value: string | undefined, field: string) => {
    if (!value) throw new CounterError("invalid_input", `${field}: wajib untuk cetak ${input.kind}`);
    return value;
  };

  if (input.kind === "receipt") {
    const order = await getOrder(ctx.db, ctx.device.storeId, need(input.orderId, "orderId"), ctx.now);
    const [station, target] = await documentStation(ctx);
    return insertJob(ctx, station, target, { type: "receipt", orderId: order.id, isReprint: reprint, document: await receiptDocument(ctx, order, reprint) });
  }

  if (input.kind === "table_checker") {
    const order = await getOrder(ctx.db, ctx.device.storeId, need(input.orderId, "orderId"), ctx.now);
    if (!order.table) throw new CounterError("unprocessable", "Table Checker hanya untuk pesanan meja.", { reason: "no_table" });
    const [station, target] = await documentStation(ctx);
    return insertJob(ctx, station, target, { type: "table_checker", orderId: order.id, isReprint: reprint, document: tableCheckerDocument(order, reprint) });
  }

  if (input.kind === "bill") {
    const session = await getTableSession(ctx.db, ctx.device.storeId, need(input.tableSessionId, "tableSessionId"), ctx.now);
    const names = await paymentNames(ctx.db);
    const [station, target] = await documentStation(ctx);
    return insertJob(ctx, station, target, {
      type: "bill",
      tableSessionId: session.id,
      tableId: session.table.id,
      isReprint: reprint,
      document: {
        kind: "bill",
        ...(await header(ctx)),
        reprint,
        tableCode: session.table.code,
        guestCount: session.guestCount,
        openedAt: session.openedAt,
        orders: session.orders
          .filter((o) => o.status !== "cancelled")
          .map((o) => ({
            orderNo: o.orderNo,
            items: itemLines(o.items),
            discounts: o.discounts.map((d) => ({ name: d.name, amount: d.amount })),
            charges: o.charges.map((c) => ({ name: c.name, amount: c.amount, isInclusive: c.isInclusive })),
            grandTotal: o.grandTotal,
          })),
        subtotal: session.subtotal,
        discountTotal: session.discountTotal,
        chargeTotal: session.chargeTotal,
        grandTotal: session.grandTotal,
        payments: session.payments
          .filter((p) => p.status === "paid")
          .map((p) => ({ method: names.get(p.method) ?? p.method, amount: p.amount, tendered: p.tendered, change: p.change, referenceNo: p.referenceNo })),
        paidTotal: session.paidTotal,
        outstanding: session.outstanding,
      },
    });
  }

  if (input.kind === "table_qr") {
    requirePermission(ctx.actor, "table.manage");
    if (!ctx.orderBaseUrl) throw new CounterError("unprocessable", "Alamat Servana Order belum diatur (ORDER_BASE_URL).", { reason: "no_order_base_url" });
    const table = await ctx.db
      .selectFrom("dining_tables")
      .select(["id", "code", "area", "qr_token"])
      .where("id", "=", need(input.tableId, "tableId"))
      .where("store_id", "=", ctx.device.storeId)
      .where("is_active", "=", true)
      .executeTakeFirst();
    if (!table) throw notFound("Meja");
    const [station, target] = await documentStation(ctx);
    return insertJob(ctx, station, target, {
      type: "table_qr",
      tableId: table.id,
      isReprint: reprint,
      document: {
        kind: "table_qr",
        ...(await header(ctx)),
        tableCode: table.code,
        area: table.area,
        url: tableOrderUrl(ctx.orderBaseUrl, ctx.device.merchantSlug, table.qr_token),
      },
    });
  }

  const shift = await shiftSummary(ctx.db, ctx.device.storeId, need(input.shiftId, "shiftId"));
  const [station, target] = await documentStation(ctx);
  // Studio decides whether the paper carries the sales section (#122). The figures stay in the job's
  // document, which is the record of the shift; the layout leaves the section out. `salesInfo` is
  // written only when off, so a report with sales keeps the shape it had before #122.
  const { shiftSalesInfo } = await loadPrintSettings(ctx.db, ctx.device.merchantId, ctx.device.storeId);
  return insertJob(ctx, station, target, {
    type: "shift_report",
    shiftId: shift.id,
    isReprint: reprint,
    document: { kind: "shift_report", ...(await header(ctx)), reprint, ...(shiftSalesInfo ? {} : { salesInfo: false }), shift },
  });
}

/** How long a device may hold a job while printing before nobody can tell whether it printed. */
const PRINT_LEASE_MS = 120_000;

/** A device that went quiet while printing leaves the job uncertain: it may or may not have printed. */
async function expirePrintLeases(db: Kysely<DB>, storeId: string, now: Date) {
  await db
    .updateTable("print_jobs")
    .set({ status: "uncertain", error_code: "timeout", error: "Perangkat tidak melaporkan hasil cetak." })
    .where("store_id", "=", storeId)
    .where("status", "=", "printing")
    .where("claim_expires_at", "<", now)
    .execute();
}

async function lockJob(ctx: CounterContext, jobId: string) {
  const job = await ctx.db
    .selectFrom("print_jobs")
    .select(["id", "type", "status", "station_id", "target_device_id", "attempts", "claimed_by_device", "claim_expires_at", "resolution", "order_id", "order_item_ids", "created_at", "is_reprint"])
    .where("id", "=", jobId)
    .where("store_id", "=", ctx.device.storeId)
    .forUpdate()
    .executeTakeFirst();
  if (!job) throw notFound("Tugas cetak");
  return job;
}

/**
 * A kitchen ticket queued before 0077, or by the previous app version during a rolling deploy, names
 * no items (`order_item_ids` null; an empty list counts too, since the trigger matches nothing in it),
 * so the 0077 trigger cannot stamp them when it goes out and their PIN-free window would stay open
 * until the 2 minutes (review 5569461243 of #380). When such a job is
 * taken to the printer or printed, the items of its order that had been taken for a ticket by the time
 * it was queued are stamped sent. That can include an item another printer's ticket carries and has
 * not printed yet: it errs towards asking for a PIN, never away from it.
 */
async function markLegacyKitchenJobSent(
  db: Kysely<DB>,
  job: { type: string; order_id: string | null; order_item_ids: string[] | null; created_at: Date },
  at: Date,
) {
  if (job.type !== "kitchen_ticket" || !job.order_id || job.order_item_ids?.length) return;
  await db
    .updateTable("order_items")
    .set({ kitchen_sent_at: at })
    .where("order_id", "=", job.order_id)
    .where("depth", "=", 0)
    .where("kitchen_sent_at", "is", null)
    .where("kitchen_printed_at", "<=", job.created_at)
    .execute();
}

/** A job is for the device it names; one that names nobody is for any device that holds its station. */
async function deviceMayPrint(ctx: CounterContext, job: { station_id: string | null; target_device_id: string | null }): Promise<boolean> {
  if (job.target_device_id) return job.target_device_id === ctx.device.id;
  if (!job.station_id) return false;
  const held = await ctx.db
    .selectFrom("device_print_stations")
    .select("station_id")
    .where("device_id", "=", ctx.device.id)
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("store_id", "=", ctx.device.storeId)
    .where("station_id", "=", job.station_id)
    .executeTakeFirst();
  return Boolean(held);
}

async function jobView(ctx: Pick<CounterContext, "db" | "device">, jobId: string): Promise<PrintJobView> {
  const [view] = await jobViews({ db: ctx.db, storeId: ctx.device.storeId }, (qb) => qb.where("j.id", "=", jobId));
  return view;
}

/**
 * A device takes a job before printing it, so no two devices print the same job. It gets the attempt
 * number it reports the outcome with. A job this device already held counts as uncertain: the app
 * lost track of it mid-print (a crash or restart), so it must not print it blindly again.
 */
export async function claimPrintJob(ctx: CounterContext, input: { jobId: string; manual?: boolean }) {
  const job = await lockJob(ctx, input.jobId);
  if (!(await deviceMayPrint(ctx, job))) {
    throw new CounterError("unprocessable", "Cetakan ini untuk perangkat lain.", { reason: "device_elsewhere" });
  }

  const refuse = (reason: string) => ({ claimed: false as const, reason });
  if (job.status === "printing") {
    const expired = job.claim_expires_at !== null && job.claim_expires_at < ctx.now;
    if (job.claimed_by_device !== ctx.device.id && !expired) return { ...refuse("claimed_elsewhere"), job: await jobView(ctx, job.id) };
    await ctx.db
      .updateTable("print_jobs")
      .set({ status: "uncertain", error_code: "unknown", error: "Cetakan terputus sebelum ada kabar dari printer." })
      .where("id", "=", job.id)
      .execute();
    return { ...refuse("uncertain"), job: await jobView(ctx, job.id) };
  }
  if (job.status !== "queued" && job.status !== "failed") return { ...refuse(job.status), job: await jobView(ctx, job.id) };
  // A late ticket is never printed by itself when the printer comes back (KSR-04): staff ask for it.
  if (isLateTicket({ type: job.type, isReprint: job.is_reprint, status: job.status, createdAt: job.created_at }, ctx.now)) {
    // Only a client that says so (manual: false, the spooler) is refused; an older app sends no field and claims as before.
    if (input.manual === false) return { ...refuse("late"), job: await jobView(ctx, job.id) };
    if (input.manual === true && !ctx.actor.permissions.has("order.create") && !ctx.actor.permissions.has("order.kitchen")) {
      throw new CounterError("forbidden", "Akun ini tidak punya izin untuk tindakan ini.", { permission: "order.create" });
    }
  }

  const attempt = job.attempts + 1;
  await ctx.db
    .updateTable("print_jobs")
    .set({
      status: "printing",
      attempts: attempt,
      claimed_by_device: ctx.device.id,
      claimed_at: ctx.now,
      claim_expires_at: new Date(ctx.now.getTime() + PRINT_LEASE_MS),
    })
    .where("id", "=", job.id)
    .execute();
  await markLegacyKitchenJobSent(ctx.db, job, ctx.now);
  return { claimed: true as const, attempt, job: await jobView(ctx, job.id) };
}

/**
 * The outcome of one attempt, from the device that holds it. `failed` means nothing printed and the
 * job may be tried again; `uncertain` means the printer may have printed it, so it waits for a person.
 * A report for an attempt that is no longer current changes nothing.
 */
export async function reportPrintJob(
  ctx: CounterContext,
  input: { jobId: string; attempt: number; outcome: "printed" | "failed" | "uncertain"; errorCode?: string; error?: string },
) {
  const job = await lockJob(ctx, input.jobId);
  if (input.outcome !== "printed" && !input.errorCode) throw new CounterError("invalid_input", "errorCode: wajib kalau cetakan gagal");
  const current = job.claimed_by_device === ctx.device.id && job.attempts === input.attempt;
  // Still printing, or its lease ran out and nobody has decided yet: the device's own report wins.
  const open = job.status === "printing" || (job.status === "uncertain" && job.resolution === null);
  if (!current || !open) return { applied: false, job: await jobView(ctx, job.id) };

  await ctx.db
    .updateTable("print_jobs")
    .set({
      status: input.outcome,
      error_code: input.outcome === "printed" ? null : input.errorCode!,
      error: input.outcome === "printed" ? null : (input.error ?? null),
      printed_at: input.outcome === "printed" ? ctx.at : null,
      claim_expires_at: null,
    })
    .where("id", "=", job.id)
    .execute();
  if (input.outcome === "printed") await markLegacyKitchenJobSent(ctx.db, job, ctx.now);
  return { applied: true, job: await jobView(ctx, job.id) };
}

/**
 * A cashier decides what happens to a job the app will not retry by itself:
 *   printed  it did come out (uncertain jobs)
 *   reprint  it did not come out: queue it again, marked as a reprint
 *   cancel   do not print it
 */
export async function resolvePrintJob(ctx: CounterContext, input: { jobId: string; outcome: "printed" | "reprint" | "cancel" }) {
  const job = await lockJob(ctx, input.jobId);
  const allowed: Record<typeof input.outcome, string[]> = {
    printed: ["uncertain"],
    reprint: ["uncertain"],
    cancel: ["queued", "failed", "uncertain"],
  };
  if (!allowed[input.outcome].includes(job.status)) {
    throw new CounterError("invalid_state", "Status cetakan ini tidak bisa diubah begitu.", { reason: job.status });
  }
  const resolved = { resolved_by: ctx.actor.membershipId, resolved_at: ctx.at };
  if (input.outcome === "printed") {
    await ctx.db
      .updateTable("print_jobs")
      .set({ status: "printed", printed_at: ctx.at, resolution: "printed", ...resolved })
      .where("id", "=", job.id)
      .execute();
    await markLegacyKitchenJobSent(ctx.db, job, ctx.now);
  } else if (input.outcome === "cancel") {
    await ctx.db
      .updateTable("print_jobs")
      .set({ status: "cancelled", resolution: "cancel", claim_expires_at: null, ...resolved })
      .where("id", "=", job.id)
      .execute();
  } else {
    await ctx.db
      .updateTable("print_jobs")
      .set({
        status: "queued",
        claimed_by_device: null,
        claimed_at: null,
        claim_expires_at: null,
        error_code: null,
        error: null,
        is_reprint: true,
        resolution: "reprint",
        // The paper says it is a copy, so a ticket that did come out after all is not taken as a second
        // order (or a second void). Void tickets queued before they carried the flag get it here.
        document: sql<Json>`CASE WHEN document ? 'reprint' OR type = 'void_ticket' THEN jsonb_set(document, '{reprint}', 'true') ELSE document END`,
        ...resolved,
      })
      .where("id", "=", job.id)
      .execute();
  }
  return jobView(ctx, job.id);
}

/** A print the device made offline, kept in the print history. */
export async function recordOfflinePrint(
  ctx: CounterContext,
  input: {
    id: string;
    stationId: string;
    type: "receipt" | "kitchen_ticket" | "bill" | "table_qr" | "shift_report" | "void_ticket";
    orderId?: string;
    tableSessionId?: string;
    tableId?: string;
    shiftId?: string;
    itemIds?: string[];
    isReprint: boolean;
    /** The "TANPA STATION" slip, so the order card keeps its mark. */
    isUnassigned?: boolean;
    status: "printed" | "failed";
    errorCode?: string;
    error?: string;
  },
) {
  const station = await ctx.db
    .selectFrom("print_stations")
    .select("id")
    .where("id", "=", input.stationId)
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("store_id", "=", ctx.device.storeId)
    .executeTakeFirst();
  if (!station) throw notFound("Station cetak");
  // A kitchen ticket names the items it carried: only those went to the kitchen, not the whole order.
  let kitchenItemIds: string[] = [];
  if (input.type === "kitchen_ticket") {
    if (!input.orderId || !input.itemIds?.length) {
      throw new CounterError("invalid_input", "orderId dan itemIds: wajib untuk tiket dapur", { field: "itemIds" });
    }
    const items = await ctx.db
      .selectFrom("order_items as oi")
      .innerJoin("orders as o", "o.id", "oi.order_id")
      .select("oi.id")
      .where("oi.order_id", "=", input.orderId)
      .where("o.store_id", "=", ctx.device.storeId)
      .where("o.merchant_id", "=", ctx.device.merchantId)
      .where("oi.depth", "=", 0)
      .where("oi.id", "in", input.itemIds)
      .execute();
    const found = new Set(items.map((item) => item.id));
    const missing = input.itemIds.filter((id) => !found.has(id));
    if (missing.length) throw new CounterError("not_found", "Item tiket dapur tidak ada di pesanan ini.", { itemIds: missing });
    kitchenItemIds = [...found];
  } else if (input.itemIds) {
    throw new CounterError("invalid_input", "itemIds: hanya untuk tiket dapur", { field: "itemIds" });
  }
  await ctx.db
    .insertInto("print_jobs")
    .values({
      id: input.id,
      store_id: ctx.device.storeId,
      station_id: station.id,
      target_device_id: ctx.device.id,
      type: input.type,
      order_id: input.orderId ?? null,
      table_session_id: input.tableSessionId ?? null,
      table_id: input.tableId ?? null,
      shift_id: input.shiftId ?? null,
      order_item_ids: input.type === "kitchen_ticket" ? kitchenItemIds : null,
      is_reprint: input.isReprint,
      is_unassigned: input.isUnassigned ?? false,
      status: input.status,
      error_code: input.status === "failed" ? (input.errorCode ?? "unknown") : null,
      error: input.error ?? null,
      requested_by: ctx.actor.membershipId,
      created_at: ctx.at,
      printed_at: input.status === "printed" ? ctx.at : null,
      device_id: ctx.device.id,
      device_created_at: ctx.at,
      synced_at: ctx.now,
    })
    .execute();
  if (input.type === "kitchen_ticket" && input.orderId && input.status === "printed") {
    await ctx.db
      .updateTable("order_items")
      .set({ kitchen_printed_at: ctx.at })
      .where("order_id", "=", input.orderId)
      .where("id", "in", kitchenItemIds)
      .where("depth", "=", 0)
      .where("kitchen_printed_at", "is", null)
      .execute();
  }
  return { id: input.id, status: input.status };
}

/**
 * Jobs this device has to deal with: waiting, failed, uncertain, or in its hands, that name this device,
 * or name nobody and are for a station this device holds.
 */
export async function listQueuedPrintJobs(ctx: Pick<CounterContext, "db" | "device">, now: Date) {
  await expirePrintLeases(ctx.db, ctx.device.storeId, now);
  const held = ctx.db
    .selectFrom("device_print_stations")
    .select("station_id")
    .where("device_id", "=", ctx.device.id)
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("store_id", "=", ctx.device.storeId);
  const jobs = await jobViews({ db: ctx.db, storeId: ctx.device.storeId }, (qb) =>
    qb
      .where("j.status", "in", ["queued", "failed", "printing", "uncertain"])
      .where((eb) =>
        eb.or([
          eb("j.target_device_id", "=", ctx.device.id),
          eb.and([eb("j.target_device_id", "is", null), eb("j.station_id", "in", held)]),
        ]),
      )
      .orderBy("j.created_at")
      .limit(100),
  );
  return jobs.map((job) => ({ ...job, late: isLateTicket(job, now) }));
}

type JobQuery = ReturnType<typeof jobQuery>;

function jobQuery(ctx: { db: Kysely<DB>; storeId: string }) {
  return ctx.db
    .selectFrom("print_jobs as j")
    .leftJoin("print_stations as st", "st.id", "j.station_id")
    .select([
      "j.id",
      "j.type",
      "j.status",
      "j.is_reprint",
      "j.is_unassigned",
      "j.document",
      "j.created_at",
      "j.attempts",
      "j.error_code",
      "j.error",
      "j.claimed_by_device",
      "j.target_device_id",
      "j.device_id as requested_by_device",
      "st.id as station_id",
      "st.name as station_name",
      "st.is_cashier as station_is_cashier",
    ])
    .where("j.store_id", "=", ctx.storeId);
}

async function jobViews(ctx: { db: Kysely<DB>; storeId: string }, filter: (qb: JobQuery) => JobQuery): Promise<PrintJobView[]> {
  const rows = await filter(jobQuery(ctx)).execute();
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    status: row.status,
    isReprint: row.is_reprint,
    isUnassigned: row.is_unassigned,
    document: row.document,
    createdAt: row.created_at,
    attempts: row.attempts,
    errorCode: row.error_code,
    error: row.error,
    claimedByDevice: row.claimed_by_device,
    requestedByDevice: row.requested_by_device,
    targetDeviceId: row.target_device_id,
    station: row.station_id ? { id: row.station_id, name: row.station_name!, isCashier: row.station_is_cashier! } : null,
  }));
}
