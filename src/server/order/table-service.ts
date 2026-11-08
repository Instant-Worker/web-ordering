import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { consumeRate } from "@/server/limits";
import { isCallStaffEnabled } from "@/server/robot/settings";
import { getTableSession } from "@/server/counter/tables";
import { cleanGuestNote } from "@/lib/ordering/guest-note";
import type { GuestTableBill, GuestTableService, TableServiceOptions, TableServiceType } from "@/types/ordering";
import { TABLE_UNAVAILABLE_MESSAGE, resolveEntry, tableServiceOptions, type EntryRequest } from "./menu";

/*
 * A guest at a table calls a waiter or asks for the bill (issue #103, ADR-040). The table comes only
 * from the table QR the guest scanned (the entry cookie), checked again on every request against the
 * merchant in the link, so a guest cannot ring another table, store or merchant. Servana Counter lists
 * the open requests (src/server/counter/service-requests.ts) and staff mark them done.
 */

const TABLE_SERVICE_TYPES: readonly TableServiceType[] = ["call_waiter", "request_bill"];

export function isTableServiceType(value: unknown): value is TableServiceType {
  return typeof value === "string" && (TABLE_SERVICE_TYPES as readonly string[]).includes(value);
}

const STATUS = {
  invalid_input: 400,
  table_required: 400,
  disabled: 403,
  not_found: 404,
  table_unavailable: 409,
  rate_limited: 429,
} as const;

export type TableServiceErrorCode = keyof typeof STATUS;

export class TableServiceError extends Error {
  constructor(
    readonly code: TableServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TableServiceError";
  }

  get status(): number {
    return STATUS[this.code];
  }
}

interface GuestTable {
  merchantId: string;
  storeId: string;
  tableId: string;
  code: string;
  area: string | null;
  options: TableServiceOptions;
}

/** The table behind the guest's entry, at an active merchant, with the store's switches. */
async function findGuestTable(db: Kysely<DB>, merchantSlug: string, entry: EntryRequest): Promise<GuestTable> {
  if (entry.kind !== "table") throw new TableServiceError("table_required", "Pindai QR di meja untuk memanggil staf.");
  const merchant = await db
    .selectFrom("merchants")
    .select("id")
    .where("slug", "=", merchantSlug)
    .where("status", "=", "active")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!merchant) throw new TableServiceError("not_found", "Merchant tidak ditemukan.");
  // The same check as ordering: a rotated, switched-off or other merchant's QR does not resolve to a table.
  const resolved = await resolveEntry(db, merchant.id, entry);
  // A store that takes dine in at the counter opens its table QRs as the store link (#139): there is no
  // table to send staff to, and the QR itself still works for ordering, so say that, not "not active".
  if (resolved?.tableQrAtCounter) throw new TableServiceError("disabled", "Cabang ini belum menerima permintaan dari meja. Silakan ke kasir.");
  if (!resolved?.table) throw new TableServiceError("table_unavailable", TABLE_UNAVAILABLE_MESSAGE);
  const channel = await db
    .selectFrom("store_channels")
    .select(["payment_timing", "dine_in_mode", "call_waiter_enabled", "request_bill_enabled"])
    .where("store_id", "=", resolved.storeId)
    .where("channel", "=", "dine_in")
    .executeTakeFirst();
  return {
    merchantId: merchant.id,
    storeId: resolved.storeId,
    tableId: resolved.table.id,
    code: resolved.table.code,
    area: resolved.table.area,
    options: tableServiceOptions(channel, await isCallStaffEnabled(db, merchant.id, resolved.storeId)),
  };
}

/** The table's bill that is still running (open, asked for, or paid and not yet closed), if any. */
async function currentSessionId(db: Kysely<DB>, storeId: string, tableId: string): Promise<{ id: string; status: string } | null> {
  const session = await db
    .selectFrom("table_sessions")
    .select(["id", "status"])
    .where("store_id", "=", storeId)
    .where("table_id", "=", tableId)
    .where("status", "in", ["open", "bill_requested", "paid"])
    .orderBy("opened_at", "desc")
    .executeTakeFirst();
  return session ?? null;
}

export interface TableServiceRequestResult {
  id: string;
  type: TableServiceType;
  requestedAt: string;
  /** False when a request of this type was already open for the table and this one was added to it. */
  created: boolean;
}

/**
 * Sends one request from the guest's table. A second request of the same type while the first is
 * still open adds to it (Counter shows one card, rings once more); asking for the bill also marks the
 * table's open bill as asked for, as the cashier's own "minta bill" does.
 */
export async function requestTableService(
  db: Kysely<DB>,
  merchantSlug: string,
  entry: EntryRequest,
  type: TableServiceType,
  now: Date = new Date(),
  guestNote?: unknown,
): Promise<TableServiceRequestResult> {
  if (!isTableServiceType(type)) throw new TableServiceError("invalid_input", "Permintaan tidak dikenal.");
  const table = await findGuestTable(db, merchantSlug, entry);
  const enabled = type === "call_waiter" ? table.options.callWaiter : table.options.requestBill;
  if (!enabled) {
    throw new TableServiceError(
      "disabled",
      type === "call_waiter" ? "Cabang ini belum menerima panggilan dari meja." : "Cabang ini belum menerima permintaan bill dari meja.",
    );
  }
  if (!(await consumeRate(db, "table_service_table", table.tableId, undefined, now))) {
    throw new TableServiceError("rate_limited", "Permintaan dari meja ini sudah banyak. Staf sedang menuju, tunggu sebentar.");
  }

  // Only a call for staff carries the guest's last message; a bill request has no reason to show.
  const note = type === "call_waiter" ? cleanGuestNote(guestNote) : null;
  return db.transaction().execute(async (trx) => {
    // The lock guest orders take to open a table's bill, so the bill found here is the one in use.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`table:${table.tableId}`}, 0))`.execute(trx);
    let sessionId: string | null = null;
    if (type === "request_bill") {
      const session = await trx
        .selectFrom("table_sessions")
        .select(["id", "status"])
        .where("store_id", "=", table.storeId)
        .where("table_id", "=", table.tableId)
        .where("status", "in", ["open", "bill_requested"])
        // The same pick as currentSessionId, so the request points at the bill the guest is shown.
        .orderBy("opened_at", "desc")
        .forUpdate()
        .executeTakeFirst();
      if (session) {
        sessionId = session.id;
        if (session.status === "open") await trx.updateTable("table_sessions").set({ status: "bill_requested" }).where("id", "=", session.id).execute();
      }
    }
    const row = await trx
      .insertInto("table_service_requests")
      .values({
        merchant_id: table.merchantId,
        store_id: table.storeId,
        table_id: table.tableId,
        table_session_id: sessionId,
        type,
        guest_note: note,
        requested_at: now,
        last_requested_at: now,
      })
      .onConflict((oc) =>
        oc
          .columns(["table_id", "type"])
          .where("status", "=", "open")
          .doUpdateSet((eb) => ({
            request_count: eb("table_service_requests.request_count", "+", 1),
            last_requested_at: now,
            guest_note: eb.fn.coalesce(eb.val(note), eb.ref("table_service_requests.guest_note")),
            table_session_id: eb.fn.coalesce("table_service_requests.table_session_id", eb.val(sessionId)),
          })),
      )
      // xmax = 0 marks a freshly inserted row. It is a PostgreSQL implementation detail, not a contract:
      // it only picks 201 or 200 and the guest page reads neither, so nothing else may rely on it.
      .returning(["id", "requested_at", sql<boolean>`(xmax = 0)`.as("created")])
      .executeTakeFirstOrThrow();
    return { id: row.id, type, requestedAt: row.requested_at.toISOString(), created: row.created };
  });
}

/** What the table's page shows: switches, the guest's requests staff have not finished, and the open bill. */
export async function getTableService(db: Kysely<DB>, merchantSlug: string, entry: EntryRequest, now: Date = new Date()): Promise<GuestTableService> {
  const table = await findGuestTable(db, merchantSlug, entry);
  // Keyed on the table the QR resolves to, which a caller cannot vary, unlike its address.
  if (!(await consumeRate(db, "table_service_read_table", table.tableId, undefined, now))) {
    throw new TableServiceError("rate_limited", "Meja ini membuka bill terlalu sering. Coba lagi sebentar lagi.");
  }
  const [pending, bill] = await Promise.all([
    db
      .selectFrom("table_service_requests")
      .select(["type", "requested_at"])
      .where("merchant_id", "=", table.merchantId)
      .where("store_id", "=", table.storeId)
      .where("table_id", "=", table.tableId)
      .where("status", "=", "open")
      .orderBy("requested_at")
      .execute(),
    table.options.openBill ? guestBill(db, table.storeId, table.tableId) : Promise.resolve(null),
  ]);
  return {
    ...table.options,
    table: { code: table.code, area: table.area },
    pending: pending.filter((row) => isTableServiceType(row.type)).map((row) => ({ type: row.type as TableServiceType, requestedAt: row.requested_at.toISOString() })),
    bill,
  };
}

interface OptionNode {
  name: string;
  qty: number;
  options: OptionNode[];
}

/** Option names as the guest picked them for one dish: a stored quantity counts every dish on the line. */
function optionNames(options: readonly OptionNode[], parentQty: number): string[] {
  return options.flatMap((option) => {
    const each = Math.max(1, Math.round(option.qty / Math.max(parentQty, 1)));
    return [each > 1 ? `${each}× ${option.name}` : option.name, ...optionNames(option.options, option.qty)];
  });
}

/** The table's running bill without anything personal: guests at the table share one QR and one page. */
async function guestBill(db: Kysely<DB>, storeId: string, tableId: string): Promise<GuestTableBill | null> {
  const current = await currentSessionId(db, storeId, tableId);
  return current ? billOfSession(db, storeId, current.id) : null;
}

/** A cancelled session is not a bill a guest sees; anything unknown reads as still open. */
function billStatusOf(status: string): GuestTableBill["status"] {
  return status === "bill_requested" || status === "paid" || status === "closed" ? status : "open";
}

/**
 * One bill as the guest reads it, running or closed (the struk of a paid bill opens it after the table
 * is free, #598). A test order is left out: the bill's totals leave it out too (`recomputeTableSession`).
 */
export async function billOfSession(db: Kysely<DB>, storeId: string, sessionId: string): Promise<GuestTableBill> {
  const session = await getTableSession(db, storeId, sessionId);
  const rounds = session.orders.filter((order) => order.status !== "cancelled" && !order.isTest);
  // Added charges make up chargeTotal; inclusive ones are already inside the prices (and subtotal), so
  // they are listed apart and the visible lines still add up to the total, as pricing computes it.
  const added = new Map<string, { name: string; amount: number }>();
  const included = new Map<string, { name: string; amount: number }>();
  for (const order of rounds) {
    for (const charge of order.charges) {
      const into = charge.isInclusive ? included : added;
      const entry = into.get(charge.name) ?? { name: charge.name, amount: 0 };
      entry.amount += charge.amount;
      into.set(charge.name, entry);
    }
  }
  return {
    status: billStatusOf(session.status),
    rounds: rounds.map((order) => ({
      id: order.id,
      // The order number the guest saw when ordering, not "#<queue number>" (#387).
      label: order.orderNo,
      placedAt: new Date(order.placedAt).toISOString(),
      items: order.items
        .filter((item) => !item.voided)
        .map((item) => ({ name: item.name, qty: item.qty, options: optionNames(item.options, item.qty), lineTotal: item.lineTotal })),
    })),
    charges: [...added.values()],
    includedCharges: [...included.values()],
    roundingAmount: session.grandTotal - (session.subtotal - session.discountTotal + session.chargeTotal),
    subtotal: session.subtotal,
    discountTotal: session.discountTotal,
    chargeTotal: session.chargeTotal,
    grandTotal: session.grandTotal,
    paidTotal: session.paidTotal,
    outstanding: session.outstanding,
  };
}
