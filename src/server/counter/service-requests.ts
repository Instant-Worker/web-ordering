import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { requirePermission } from "./auth";
import type { CounterContext } from "./context";
import { notFound } from "./errors";

/*
 * Requests guests send from their table (call a waiter, ask for the bill; src/server/order/table-service.ts).
 * Counter lists the open ones for its store, hears new ones on the live topic `service`, and staff mark
 * each done. Every read and write is scoped to the device's merchant and store.
 */

export interface ServiceRequestView {
  id: string;
  type: "call_waiter" | "request_bill";
  status: "open" | "done";
  table: { id: string; code: string; area: string | null };
  /** How many times the guest asked while this request was open. */
  requestCount: number;
  /** The guest's last chat message when they called from Kak Servi; already cut and cleaned. */
  guestNote: string | null;
  requestedAt: Date;
  lastRequestedAt: Date;
  resolvedAt: Date | null;
}

const select = (db: Kysely<DB>, device: CounterContext["device"]) =>
  db
    .selectFrom("table_service_requests as r")
    .innerJoin("dining_tables as t", "t.id", "r.table_id")
    .select([
      "r.id",
      "r.type",
      "r.status",
      "r.request_count",
      "r.guest_note",
      "r.requested_at",
      "r.last_requested_at",
      "r.resolved_at",
      "t.id as table_id",
      "t.code as table_code",
      "t.area as table_area",
    ])
    .where("r.merchant_id", "=", device.merchantId)
    .where("r.store_id", "=", device.storeId);

function view(row: {
  id: string;
  type: string;
  status: string;
  request_count: number;
  guest_note: string | null;
  requested_at: Date;
  last_requested_at: Date;
  resolved_at: Date | null;
  table_id: string;
  table_code: string;
  table_area: string | null;
}): ServiceRequestView {
  return {
    id: row.id,
    type: row.type as ServiceRequestView["type"],
    status: row.status as ServiceRequestView["status"],
    table: { id: row.table_id, code: row.table_code, area: row.table_area },
    requestCount: row.request_count,
    guestNote: row.guest_note,
    requestedAt: row.requested_at,
    lastRequestedAt: row.last_requested_at,
    resolvedAt: row.resolved_at,
  };
}

/** The store's open requests, oldest first, so the table that has waited longest is on top. */
export async function listServiceRequests(ctx: Pick<CounterContext, "db" | "device">): Promise<ServiceRequestView[]> {
  const rows = await select(ctx.db, ctx.device)
    .where("r.status", "=", "open")
    .orderBy("r.requested_at")
    .orderBy(sql`length(t.code)`)
    .orderBy("t.code")
    .execute();
  return rows.map(view);
}

/** Marks a request done. Done twice (two tills, a replay) answers with the request as it is. */
export async function resolveServiceRequest(ctx: CounterContext, input: { requestId: string }): Promise<ServiceRequestView> {
  requirePermission(ctx.actor, "table.manage");
  const current = await select(ctx.db, ctx.device).where("r.id", "=", input.requestId).forUpdate(["r"]).executeTakeFirst();
  if (!current) throw notFound("Panggilan meja");
  if (current.status === "done") return view(current);
  await ctx.db
    .updateTable("table_service_requests")
    // The guest's own words are kept only while the call is open (owner, 11 Nov 2026, #1178).
    .set({ status: "done", resolved_at: ctx.at, resolved_by: ctx.actor.membershipId, resolved_device_id: ctx.device.id, guest_note: null })
    .where("id", "=", current.id)
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("store_id", "=", ctx.device.storeId)
    .execute();
  return view({ ...current, status: "done", resolved_at: ctx.at, guest_note: null });
}
