import "server-only";
import { sql, type Kysely } from "kysely";
import { COST_CATEGORIES, type CostCategory, type CostRecurrence } from "@/lib/pnl/proration";
import type { DB } from "@/server/db/types";
import { isUuid } from "@/server/menu/validation";
import { isDate } from "@/server/reports/filters";
import type { ReportScope } from "@/server/reports/scope";

/*
 * Operating costs (ADR-052): what a store spends besides ingredients, recorded by the owner or a store
 * manager. A cost without a store is a head-office cost; only staff who may see every store
 * (`scope.storeIds === null`) read or write one. Staff limited to some stores read and write only
 * those stores' costs. Every query names the merchant.
 */

export const COST_AMOUNT_MAX = 100_000_000_000;
export const COST_DESCRIPTION_MAX = 120;

export interface CostInput {
  storeId: string | null;
  category: CostCategory;
  description: string;
  amount: number;
  recurrence: CostRecurrence;
  startsOn: string;
  endsOn: string | null;
}

export interface OperatingCost extends CostInput {
  id: string;
  storeName: string | null;
  updatedAt: Date;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** The cost was not found, or is outside the stores the staff member may manage. */
export class CostAccessError extends Error {}

const fail = <T>(error: string): Parsed<T> => ({ ok: false, error });

/** Reads an amount as staff type it: "6000000", "6.000.000" or "Rp 6.000.000". Whole rupiah only. */
export function parseCostAmount(input: string): Parsed<number> {
  const text = input.replace(/^\s*rp\.?\s*/i, "").replace(/\s+/g, "");
  if (text === "") return fail("Isi jumlah biaya.");
  const match = /^(\d{1,3}(?:\.\d{3})+|\d+)$/.exec(text);
  if (!match) return fail("Jumlah harus rupiah bulat, misalnya 6000000 atau 6.000.000.");
  const value = Number(match[1].replaceAll(".", ""));
  if (value <= 0) return fail("Jumlah harus lebih dari 0.");
  if (!Number.isSafeInteger(value) || value > COST_AMOUNT_MAX) return fail(`Jumlah paling besar Rp${COST_AMOUNT_MAX.toLocaleString("id-ID")}.`);
  return { ok: true, value };
}

type Fields = Record<string, string | undefined>;

/** Checks a cost form. `store` is a store id or "" for head office. */
export function parseCostInput(fields: Fields): Parsed<CostInput> {
  const store = (fields.store ?? "").trim();
  if (store !== "" && !isUuid(store)) return fail("Pilih cabang.");
  const category = fields.category ?? "";
  if (!(COST_CATEGORIES as readonly string[]).includes(category)) return fail("Pilih jenis biaya.");
  const recurrence = fields.recurrence;
  if (recurrence !== "monthly" && recurrence !== "once") return fail("Pilih bulanan atau sekali.");
  const description = (fields.description ?? "").trim().replace(/\s+/g, " ");
  if (description.length > COST_DESCRIPTION_MAX) return fail(`Keterangan paling panjang ${COST_DESCRIPTION_MAX} huruf.`);
  const amount = parseCostAmount(fields.amount ?? "");
  if (!amount.ok) return amount;
  const startsOn = fields.startsOn ?? "";
  if (!isDate(startsOn)) return fail(recurrence === "once" ? "Isi tanggal biaya." : "Isi tanggal mulai.");
  const endsRaw = recurrence === "monthly" ? (fields.endsOn ?? "").trim() : "";
  if (endsRaw !== "" && !isDate(endsRaw)) return fail("Tanggal selesai tidak valid.");
  if (endsRaw !== "" && endsRaw < startsOn) return fail("Tanggal selesai tidak boleh sebelum tanggal mulai.");
  return {
    ok: true,
    value: {
      storeId: store === "" ? null : store.toLowerCase(),
      category: category as CostCategory,
      description,
      amount: amount.value,
      recurrence,
      startsOn,
      endsOn: endsRaw === "" ? null : endsRaw,
    },
  };
}

/** Whether the staff member may see and record costs of this store (null: head office). */
export function maySeeCostStore(scope: ReportScope, storeId: string | null): boolean {
  if (storeId === null) return scope.storeIds === null;
  return scope.storeIds === null || scope.storeIds.includes(storeId);
}

/** The merchant's costs the staff member may see, newest first. `from`/`to` keep those that touch the period. */
export async function listCosts(
  db: Kysely<DB>,
  scope: ReportScope,
  period: { from: string; to: string } | null = null,
): Promise<OperatingCost[]> {
  if (scope.storeIds && scope.storeIds.length === 0) return [];
  let query = db
    .selectFrom("operating_costs as c")
    .leftJoin("stores as s", (join) => join.onRef("s.id", "=", "c.store_id").onRef("s.merchant_id", "=", "c.merchant_id"))
    .select([
      "c.id",
      "c.store_id",
      "s.name as store_name",
      "c.category",
      "c.description",
      "c.amount",
      "c.recurrence",
      "c.starts_on",
      "c.ends_on",
      "c.updated_at",
    ])
    .where("c.merchant_id", "=", scope.merchantId)
    .where("c.deleted_at", "is", null)
    // A deleted store's costs leave the list and the report with it.
    .where((eb) => eb.or([eb("c.store_id", "is", null), eb("s.deleted_at", "is", null)]));
  if (scope.storeIds) query = query.where("c.store_id", "in", [...scope.storeIds]);
  if (period) {
    const from = sql<Date>`${period.from}::date`;
    const to = sql<Date>`${period.to}::date`;
    query = query
      .where("c.starts_on", "<=", to)
      .where((eb) =>
        eb.or([
          eb.and([eb("c.recurrence", "=", "once"), eb("c.starts_on", ">=", from)]),
          eb.and([eb("c.recurrence", "=", "monthly"), eb.or([eb("c.ends_on", "is", null), eb("c.ends_on", ">=", from)])]),
        ]),
      );
  }
  const rows = await query.orderBy("c.starts_on", "desc").orderBy("c.created_at", "desc").execute();
  return rows.map((r) => ({
    id: r.id,
    storeId: r.store_id,
    storeName: r.store_name,
    category: r.category as CostCategory,
    description: r.description,
    amount: Number(r.amount),
    recurrence: r.recurrence as CostRecurrence,
    startsOn: dateText(r.starts_on),
    endsOn: r.ends_on === null ? null : dateText(r.ends_on),
    updatedAt: new Date(r.updated_at),
  }));
}

/** A `date` column as `YYYY-MM-DD`, however the driver hands it over. */
function dateText(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

/** Refuses a store the staff member may not manage, or one that is not the merchant's live store. */
async function assertStore(db: Kysely<DB>, scope: ReportScope, storeId: string | null): Promise<void> {
  if (!maySeeCostStore(scope, storeId)) throw new CostAccessError("store outside the staff member's stores");
  if (storeId === null) return;
  const store = await db
    .selectFrom("stores")
    .select("id")
    .where("merchant_id", "=", scope.merchantId)
    .where("id", "=", storeId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!store) throw new CostAccessError("store not found for this merchant");
}

const columns = (input: CostInput) => ({
  store_id: input.storeId,
  category: input.category,
  description: input.description,
  amount: input.amount,
  recurrence: input.recurrence,
  starts_on: input.startsOn,
  ends_on: input.recurrence === "monthly" ? input.endsOn : null,
});

export async function createCost(db: Kysely<DB>, scope: ReportScope, membershipId: string | null, input: CostInput): Promise<string> {
  await assertStore(db, scope, input.storeId);
  const row = await db
    .insertInto("operating_costs")
    .values({ merchant_id: scope.merchantId, ...columns(input), created_by: membershipId, updated_by: membershipId })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

/** The cost when the staff member may change it; otherwise a `CostAccessError`. */
async function visibleCost(db: Kysely<DB>, scope: ReportScope, id: string) {
  if (!isUuid(id)) throw new CostAccessError("unknown cost");
  const cost = await db
    .selectFrom("operating_costs")
    .select(["id", "store_id"])
    .where("merchant_id", "=", scope.merchantId)
    .where("id", "=", id)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!cost || !maySeeCostStore(scope, cost.store_id)) throw new CostAccessError("unknown cost");
  return cost;
}

export async function updateCost(db: Kysely<DB>, scope: ReportScope, membershipId: string | null, id: string, input: CostInput): Promise<void> {
  const cost = await visibleCost(db, scope, id);
  await assertStore(db, scope, input.storeId);
  await db
    .updateTable("operating_costs")
    .set({ ...columns(input), updated_by: membershipId, updated_at: new Date() })
    .where("merchant_id", "=", scope.merchantId)
    .where("id", "=", cost.id)
    .where("deleted_at", "is", null)
    .execute();
}

/**
 * Removes a cost from the list and every report. False when there is nothing the staff member may
 * delete: already deleted, another store's or another merchant's.
 */
export async function deleteCost(db: Kysely<DB>, scope: ReportScope, membershipId: string | null, id: string): Promise<boolean> {
  const cost = await visibleCost(db, scope, id).catch((error: unknown) => {
    if (error instanceof CostAccessError) return null;
    throw error;
  });
  if (!cost) return false;
  const result = await db
    .updateTable("operating_costs")
    .set({ deleted_at: new Date(), updated_by: membershipId, updated_at: new Date() })
    .where("merchant_id", "=", scope.merchantId)
    .where("id", "=", cost.id)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  return Number(result.numUpdatedRows) === 1;
}
