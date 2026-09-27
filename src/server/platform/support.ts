import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { audit } from "@/server/menu/service";
import { platformAudit } from "./audit";

type Db = Kysely<DB> | Transaction<DB>;

/** The name of each merchant's platform role. Staff never see it (ADR-033). */
export const PLATFORM_ROLE_NAME = "Admin platform Servana";

/** The merchant's platform role, made on first use. It has no role_permissions rows. */
async function platformRole(trx: Transaction<DB>, merchantId: string): Promise<string> {
  const find = () => trx.selectFrom("roles").select("id").where("merchant_id", "=", merchantId).where("is_platform", "=", true).executeTakeFirst();
  const existing = await find();
  if (existing) return existing.id;
  // Staff roles may already carry the name (the merchant picks role names); the platform role then takes
  // the first free "(sistem)" suffix.
  const taken = new Set(
    (await trx.selectFrom("roles").select("name").where("merchant_id", "=", merchantId).where("name", "like", `${PLATFORM_ROLE_NAME}%`).execute()).map(
      (r) => r.name,
    ),
  );
  let name = PLATFORM_ROLE_NAME;
  for (let n = 1; taken.has(name); n++) name = n === 1 ? `${PLATFORM_ROLE_NAME} (sistem)` : `${PLATFORM_ROLE_NAME} (sistem ${n})`;
  // No conflict target: a race on either the one-platform-role index or UNIQUE (merchant_id, name) ends
  // in a no-op, and the lookup below finds the role the other request made.
  const created = await trx
    .insertInto("roles")
    .values({
      merchant_id: merchantId,
      name,
      description: "Akses dukungan admin platform. Tidak tampil di daftar staf.",
      is_system: true,
      is_platform: true,
    })
    .onConflict((oc) => oc.doNothing())
    .returning("id")
    .executeTakeFirst();
  if (created) return created.id;
  const again = await find();
  if (!again) throw new Error("The platform role could not be created.");
  return again.id;
}

/**
 * The membership a platform admin works through in one merchant: their own active staff membership if
 * they have one, else a support membership, made or re-enabled here. A staff membership the merchant
 * disabled becomes the support membership, so the admin's changes are never written with an empty
 * `changed_by`; if the merchant invites them again, accepting turns it back into staff. Null only when
 * the merchant does not exist.
 *
 * Runs inside `db` when it is already a transaction. The caller has checked that the user is a platform
 * admin.
 */
export async function ensureSupportMembership(db: Db, userId: string, merchantId: string, now = new Date()): Promise<string | null> {
  if (db.isTransaction) return ensureIn(db as Transaction<DB>, userId, merchantId, now);
  return db.transaction().execute((trx) => ensureIn(trx, userId, merchantId, now));
}

async function ensureIn(trx: Transaction<DB>, userId: string, merchantId: string, now: Date): Promise<string | null> {
  const merchant = await trx.selectFrom("merchants").select("id").where("id", "=", merchantId).where("deleted_at", "is", null).executeTakeFirst();
  if (!merchant) return null;
  const find = () =>
    trx
      .selectFrom("memberships")
      .select(["id", "status", "is_platform_support"])
      .where("merchant_id", "=", merchantId)
      .where("user_id", "=", userId)
      .forUpdate()
      .executeTakeFirst();
  let existing = await find();
  if (!existing) {
    const roleId = await platformRole(trx, merchantId);
    const created = await trx
      .insertInto("memberships")
      .values({ user_id: userId, merchant_id: merchantId, role_id: roleId, status: "active", is_platform_support: true })
      .onConflict((oc) => oc.columns(["user_id", "merchant_id"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (created) {
      await platformAudit(trx, userId, { action: "merchant_opened", merchantId }, now);
      return created.id;
    }
    existing = await find();
    if (!existing) throw new Error("The support membership could not be created.");
  }
  if (existing.status === "active") return existing.id;
  if (existing.is_platform_support) {
    await trx.updateTable("memberships").set({ status: "active" }).where("id", "=", existing.id).execute();
    return existing.id;
  }
  // A staff membership that is not active becomes the support membership. Its role and store list stay
  // as the merchant set them (support access ignores both), so accepting a new invite, or the merchant
  // reading its own log, shows what they chose; the merchant's log records the change.
  await trx.updateTable("memberships").set({ status: "active", is_platform_support: true }).where("id", "=", existing.id).execute();
  await audit(
    trx,
    { merchantId, membershipId: existing.id },
    "memberships",
    existing.id,
    { status: existing.status, is_platform_support: false },
    { status: "active", is_platform_support: true },
    "console",
  );
  await platformAudit(trx, userId, { action: "merchant_opened", merchantId, detail: { from: `staff_${existing.status}`, to: "support" } }, now);
  return existing.id;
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
