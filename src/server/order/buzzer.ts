import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import {
  BUZZER_DEFAULT_MAX,
  BUZZER_HOLDING_STATUSES,
  GUEST_BUZZER_CHANGES_MAX,
  BUZZER_TAKEN_MESSAGE,
  GUEST_BUZZER_EDIT_STATUSES,
  checkBuzzer,
  type BuzzerMode,
} from "@/lib/ordering/buzzer";

/** The partial unique index of migration 0139; a 23505 on it means another open order holds the number. */
export const BUZZER_INDEX = "orders_open_buzzer_uq";

export class BuzzerError extends Error {
  constructor(
    readonly code: "not_found" | "locked" | "invalid" | "taken",
    message: string,
  ) {
    super(message);
    this.name = "BuzzerError";
  }
}

export const isBuzzerTaken = (error: unknown) =>
  (error as { code?: string; constraint?: string }).code === "23505" && (error as { constraint?: string }).constraint === BUZZER_INDEX;

/** The store's buzzer setting over the merchant's (null on the store follows the merchant); read in code, ADR-050. */
export async function loadBuzzerRules(db: Kysely<DB>, merchantId: string, storeId: string): Promise<{ mode: BuzzerMode; max: number }> {
  const row = await db
    .selectFrom("stores as st")
    .innerJoin("merchant_settings as ms", "ms.merchant_id", "st.merchant_id")
    .leftJoin("store_settings as ss", "ss.store_id", "st.id")
    .select([sql<string>`coalesce(ss.buzzer_mode, ms.buzzer_mode)`.as("mode"), sql<number>`coalesce(ss.buzzer_max, ms.buzzer_max)`.as("max")])
    .where("st.id", "=", storeId)
    .where("st.merchant_id", "=", merchantId)
    .executeTakeFirst();
  return { mode: (row?.mode as BuzzerMode | undefined) ?? "off", max: row?.max ?? BUZZER_DEFAULT_MAX };
}

const REFUSED_NOTE = "Tamu mencoba mengubah nomor buzzer lebih dari 3 kali, ditolak";

export type BuzzerActor = { type: "customer" } | { type: "staff"; membershipId: string };

/**
 * Changes the number of an open order and writes it to the order's log. A guest may change a number the order
 * already has until it is ready; staff may set, change or clear it until the order is finished (R-BZ-05). The
 * same checks as checkout, against the database: the range, and one open order per number per store.
 */
export async function changeOrderBuzzer(
  db: Kysely<DB>,
  input: { merchantId: string; orderId: string; raw: unknown; actor: BuzzerActor; sources?: readonly string[]; storeIds?: readonly string[] },
  now: Date = new Date(),
): Promise<{ buzzerNumber: number | null }> {
  const staff = input.actor.type === "staff";
  try {
    const done = await db.transaction().execute(async (trx) => {
      let query = trx
        .selectFrom("orders")
        .select(["store_id", "status", "buzzer_number"])
        .where("id", "=", input.orderId)
        .where("merchant_id", "=", input.merchantId);
      if (input.sources) query = query.where("source", "in", [...input.sources]);
      if (input.storeIds) query = query.where("store_id", "in", [...input.storeIds]);
      const order = await query.forUpdate().executeTakeFirst();
      if (!order) throw new BuzzerError("not_found", "Pesanan tidak ditemukan.");
      const editable: readonly string[] = staff ? BUZZER_HOLDING_STATUSES : GUEST_BUZZER_EDIT_STATUSES;
      if (!editable.includes(order.status)) throw new BuzzerError("locked", staff ? "Pesanan ini sudah selesai." : "Pesanan sudah siap. Nomor buzzer tidak bisa diubah lagi.");
      if (!staff && order.buzzer_number === null) throw new BuzzerError("locked", "Pesanan ini tidak memakai nomor buzzer.");
      const rules = await loadBuzzerRules(trx, input.merchantId, order.store_id);
      // The switch went off after the order was placed: it keeps its number, but the guest changes it no more (staff still may).
      if (!staff && rules.mode === "off") throw new BuzzerError("locked", "Nomor buzzer sudah tidak dipakai. Minta bantuan kasir.");
      const checked = checkBuzzer(input.raw, staff ? "optional" : "required", rules.max);
      if (!checked.ok) throw new BuzzerError("invalid", checked.message);
      if (checked.value === order.buzzer_number) return { buzzerNumber: order.buzzer_number };
      if (!staff) {
        const changes = await trx
          .selectFrom("order_status_history")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("order_id", "=", input.orderId)
          .where("actor_type", "=", "customer")
          .where("note", "like", "Nomor buzzer diubah%")
          .executeTakeFirstOrThrow();
        if (Number(changes.n) >= GUEST_BUZZER_CHANGES_MAX) {
          // The refusal is committed (the error is thrown after the transaction) so staff see the guest tried, once.
          const seen = await trx
            .selectFrom("order_status_history")
            .select("id")
            .where("order_id", "=", input.orderId)
            .where("note", "=", REFUSED_NOTE)
            .executeTakeFirst();
          if (!seen) {
            await trx
              .insertInto("order_status_history")
              .values({ order_id: input.orderId, from_status: order.status, to_status: order.status, actor_type: "customer", note: REFUSED_NOTE, created_at: now })
              .execute();
          }
          return { refused: true as const };
        }
      }
      await trx
        .updateTable("orders")
        .set({ buzzer_number: checked.value })
        .where("id", "=", input.orderId)
        .where("merchant_id", "=", input.merchantId)
        .where("store_id", "=", order.store_id)
        .execute();
      const was = order.buzzer_number === null ? "tanpa nomor" : String(order.buzzer_number);
      await trx
        .insertInto("order_status_history")
        .values({
          order_id: input.orderId,
          from_status: order.status,
          to_status: order.status,
          actor_type: staff ? "staff" : "customer",
          actor_id: input.actor.type === "staff" ? input.actor.membershipId : null,
          note: checked.value === null ? `Nomor buzzer dilepas (sebelumnya ${was})` : `Nomor buzzer diubah: ${was} menjadi ${checked.value}`,
          created_at: now,
        })
        .execute();
      return { buzzerNumber: checked.value };
    });
    if ("refused" in done) throw new BuzzerError("locked", `Nomor buzzer sudah diubah ${GUEST_BUZZER_CHANGES_MAX} kali. Minta bantuan kasir.`);
    return done;
  } catch (error) {
    if (isBuzzerTaken(error)) throw new BuzzerError("taken", BUZZER_TAKEN_MESSAGE);
    throw error;
  }
}
