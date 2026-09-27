import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { platformAudit } from "./audit";

type Db = Kysely<DB> | Transaction<DB>;

/** The name of each merchant's platform role. Staff never see it (ADR-033). */
export const PLATFORM_ROLE_NAME = "Admin platform Servana";

/** The merchant's platform role, made on first use. It has no role_permissions rows. */
async function platformRole(trx: Transaction<DB>, merchantId: string): Promise<string> {
  const existing = await trx
    .selectFrom("roles")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("is_platform", "=", true)
    .executeTakeFirst();
  if (existing) return existing.id;
  // A staff role may already carry the name; the platform role then gets a suffix.
  const clash = await trx
    .selectFrom("roles")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("name", "=", PLATFORM_ROLE_NAME)
    .executeTakeFirst();
  const created = await trx
    .insertInto("roles")
    .values({
      merchant_id: merchantId,
      name: clash ? `${PLATFORM_ROLE_NAME} (sistem)` : PLATFORM_ROLE_NAME,
      description: "Akses dukungan admin platform. Tidak tampil di daftar staf.",
      is_system: true,
      is_platform: true,
    })
    .onConflict((oc) => oc.column("merchant_id").where("is_platform", "=", true).doNothing())
    .returning("id")
    .executeTakeFirst();
  if (created) return created.id;
  // Another request made it first.
  const again = await trx
    .selectFrom("roles")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("is_platform", "=", true)
    .executeTakeFirstOrThrow();
  return again.id;
}

/**
 * The membership a platform admin works through in one merchant: their own active staff membership if
 * they have one, else a support membership, made or re-enabled here. Null when they have a staff
 * membership there that is invited or disabled: that one is left alone and the admin works without a
 * membership, as before ADR-033.
 *
 * The caller has checked that the user is a platform admin.
 */
export async function ensureSupportMembership(db: Kysely<DB>, userId: string, merchantId: string, now = new Date()): Promise<string | null> {
  return db.transaction().execute(async (trx) => {
    const merchant = await trx
      .selectFrom("merchants")
      .select("id")
      .where("id", "=", merchantId)
      .where("deleted_at", "is", null)
      .executeTakeFirst();
    if (!merchant) return null;
    const existing = await trx
      .selectFrom("memberships")
      .select(["id", "status", "is_platform_support"])
      .where("merchant_id", "=", merchantId)
      .where("user_id", "=", userId)
      .forUpdate()
      .executeTakeFirst();
    if (existing) {
      if (existing.status === "active") return existing.id;
      if (!existing.is_platform_support) return null;
      await trx.updateTable("memberships").set({ status: "active" }).where("id", "=", existing.id).execute();
      return existing.id;
    }
    const roleId = await platformRole(trx, merchantId);
    const created = await trx
      .insertInto("memberships")
      .values({ user_id: userId, merchant_id: merchantId, role_id: roleId, status: "active", is_platform_support: true })
      .onConflict((oc) => oc.columns(["user_id", "merchant_id"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!created) {
      const raced = await trx
        .selectFrom("memberships")
        .select(["id", "status"])
        .where("merchant_id", "=", merchantId)
        .where("user_id", "=", userId)
        .executeTakeFirstOrThrow();
      return raced.status === "active" ? raced.id : null;
    }
    await platformAudit(trx, userId, { action: "merchant_opened", merchantId }, now);
    return created.id;
  });
}

/** Ends every support membership of a user, and their Counter sessions, when they stop being a platform admin. */
export async function disableSupportMemberships(db: Db, userId: string, now = new Date()): Promise<void> {
  const ended = await db
    .updateTable("memberships")
    .set({ status: "disabled" })
    .where("user_id", "=", userId)
    .where("is_platform_support", "=", true)
    .where("status", "=", "active")
    .returning("id")
    .execute();
  if (!ended.length) return;
  await db
    .updateTable("counter_sessions")
    .set({ revoked_at: now })
    .where(
      "membership_id",
      "in",
      ended.map((row) => row.id),
    )
    .where("revoked_at", "is", null)
    .execute();
}
