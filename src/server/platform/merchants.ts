import { sql, type Kysely } from "kysely";
import { isPausedNow } from "@/lib/stores/pause";
import type { DB } from "@/server/db/types";
import { normalizeEmail } from "@/server/auth/policy";
import { hashSessionToken, newSessionToken } from "@/server/auth/tokens";
import { audit } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { freeSlug, seedMerchant } from "@/server/onboarding/service";
import { starterChannels, starterTiming } from "@/server/stores/starter-channels";
import { slugify } from "@/server/onboarding/slug";
import { realOrder } from "@/server/order/test-orders";
import { INVITE_TTL_MS } from "@/server/staff/staff";
import { StoreConfigError, parseStoreInput, type StoreInput } from "@/server/stores/config";
import { platformAudit } from "./audit";
import { ensureSupportMembership } from "./support";

/*
 * The platform console's view of merchants and their stores (ADR-033). Every function here is called
 * only after `requirePlatformAdmin`; `adminId` is that admin's user id, recorded in the platform audit log.
 */

export class PlatformError extends Error {}

export type MerchantStatus = "active" | "suspended" | "closed";
export const MERCHANT_STATUSES: readonly MerchantStatus[] = ["active", "suspended", "closed"];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
/** Paths under the site root that a merchant slug must not shadow in links and docs. */
const RESERVED_SLUGS = new Set(["admin", "api", "counter", "media", "order", "platform", "servana", "www", "static", "_next"]);

/** Orders that count as sales in the console: placed and not expired, cancelled or refunded. */
export const SALE_STATUSES = ["placed", "sent_to_pos", "pos_failed", "preparing", "ready", "completed"] as const;

export interface PlatformMerchantRow {
  id: string;
  name: string;
  slug: string;
  status: MerchantStatus;
  statusReason: string | null;
  createdAt: Date;
  storeCount: number;
  activeStoreCount: number;
  staffCount: number;
  dishCount: number;
  orders7d: number;
  sales7d: number;
  lastOrderAt: Date | null;
}

export interface MerchantFilter {
  q?: string;
  status?: MerchantStatus | "all";
}

/** Every merchant that is not deleted, newest activity first within each status, with counts for the list. */
export async function listPlatformMerchants(db: Kysely<DB>, filter: MerchantFilter = {}, now = new Date()): Promise<PlatformMerchantRow[]> {
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  let query = db
    .selectFrom("merchants as m")
    .select((eb) => [
      "m.id",
      "m.name",
      "m.slug",
      "m.status",
      "m.status_reason",
      "m.created_at",
      eb
        .selectFrom("stores as s")
        .select((e) => e.fn.countAll<string>().as("n"))
        .whereRef("s.merchant_id", "=", "m.id")
        .where("s.deleted_at", "is", null)
        .as("store_count"),
      eb
        .selectFrom("stores as s")
        .select((e) => e.fn.countAll<string>().as("n"))
        .whereRef("s.merchant_id", "=", "m.id")
        .where("s.deleted_at", "is", null)
        .where("s.is_active", "=", true)
        .as("active_store_count"),
      eb
        .selectFrom("memberships as ms")
        .select((e) => e.fn.countAll<string>().as("n"))
        .whereRef("ms.merchant_id", "=", "m.id")
        .where("ms.status", "=", "active")
        .where("ms.is_platform_support", "=", false)
        .as("staff_count"),
      eb
        .selectFrom("dishes as d")
        .select((e) => e.fn.countAll<string>().as("n"))
        .whereRef("d.merchant_id", "=", "m.id")
        .where("d.kind", "=", "item")
        .where("d.deleted_at", "is", null)
        .as("dish_count"),
      eb
        .selectFrom("orders as o")
        .select((e) => e.fn.countAll<string>().as("n"))
        .whereRef("o.merchant_id", "=", "m.id")
        .where("o.placed_at", ">=", since)
        .where("o.status", "in", SALE_STATUSES)
        .where(realOrder("o"))
        .as("orders_7d"),
      eb
        .selectFrom("orders as o")
        .select((e) => e.fn.coalesce(e.fn.sum<string>("o.grand_total"), sql<string>`0`).as("n"))
        .whereRef("o.merchant_id", "=", "m.id")
        .where("o.placed_at", ">=", since)
        .where("o.status", "in", SALE_STATUSES)
        .where(realOrder("o"))
        .as("sales_7d"),
      eb
        .selectFrom("orders as o")
        .select((e) => e.fn.max("o.placed_at").as("n"))
        .whereRef("o.merchant_id", "=", "m.id")
        .where(realOrder("o"))
        .as("last_order_at"),
    ])
    .where("m.deleted_at", "is", null)
    .orderBy(sql`case m.status when 'active' then 0 when 'suspended' then 1 else 2 end`)
    .orderBy("m.name");
  if (filter.status && filter.status !== "all") query = query.where("m.status", "=", filter.status);
  const q = (filter.q ?? "").trim().toLowerCase();
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    query = query.where((eb) =>
      eb.or([
        eb(eb.fn("lower", ["m.name"]), "like", like),
        eb("m.slug", "like", like),
        eb.exists(
          eb
            .selectFrom("stores as s")
            .select("s.id")
            .whereRef("s.merchant_id", "=", "m.id")
            .where("s.deleted_at", "is", null)
            .where((inner) => inner.or([inner(inner.fn("lower", ["s.name"]), "like", like), inner(inner.fn("lower", ["s.code"]), "like", like)])),
        ),
      ]),
    );
  }
  const rows = await query.execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status as MerchantStatus,
    statusReason: row.status_reason,
    createdAt: new Date(row.created_at),
    storeCount: Number(row.store_count ?? 0),
    activeStoreCount: Number(row.active_store_count ?? 0),
    staffCount: Number(row.staff_count ?? 0),
    dishCount: Number(row.dish_count ?? 0),
    orders7d: Number(row.orders_7d ?? 0),
    sales7d: Number(row.sales_7d ?? 0),
    lastOrderAt: row.last_order_at ? new Date(row.last_order_at as string | Date) : null,
  }));
}

export interface PlatformOverview {
  merchants: Record<MerchantStatus, number>;
  stores: { total: number; active: number };
  staff: number;
  platformAdmins: number;
  ordersToday: number;
  salesToday: number;
}

/** Totals across the platform. "Today" is the last 24 hours, so it does not depend on one store's time zone. */
export async function platformOverview(db: Kysely<DB>, now = new Date()): Promise<PlatformOverview> {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [merchants, stores, staff, admins, orders] = await Promise.all([
    db
      .selectFrom("merchants")
      .select(["status", (eb) => eb.fn.countAll<string>().as("n")])
      .where("deleted_at", "is", null)
      .groupBy("status")
      .execute(),
    db
      .selectFrom("stores as s")
      .innerJoin("merchants as m", "m.id", "s.merchant_id")
      .select((eb) => [
        eb.fn.countAll<string>().as("total"),
        eb.fn.count<string>("s.id").filterWhere("s.is_active", "=", true).as("active"),
      ])
      .where("s.deleted_at", "is", null)
      .where("m.deleted_at", "is", null)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("memberships")
      .select((eb) => eb.fn.count<string>("user_id").distinct().as("n"))
      .where("status", "=", "active")
      .where("is_platform_support", "=", false)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("users")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("is_platform_admin", "=", true)
      .where("disabled_at", "is", null)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("orders")
      .select((eb) => [eb.fn.countAll<string>().as("n"), eb.fn.coalesce(eb.fn.sum<string>("grand_total"), sql<string>`0`).as("total")])
      .where("placed_at", ">=", since)
      .where("status", "in", SALE_STATUSES)
      .where(realOrder("orders"))
      .executeTakeFirstOrThrow(),
  ]);
  const count = (status: MerchantStatus) => Number(merchants.find((m) => m.status === status)?.n ?? 0);
  return {
    merchants: { active: count("active"), suspended: count("suspended"), closed: count("closed") },
    stores: { total: Number(stores.total), active: Number(stores.active) },
    staff: Number(staff.n),
    platformAdmins: Number(admins.n),
    ordersToday: Number(orders.n),
    salesToday: Number(orders.total),
  };
}

interface PlatformStore {
  id: string;
  code: string;
  name: string;
  address: string | null;
  isActive: boolean;
  plan: StorePlan;
  isPaused: boolean;
  channels: string[];
  tableCount: number;
  deviceCount: number;
  orders7d: number;
}

interface PlatformMember {
  userId: string;
  fullName: string;
  email: string;
  roleName: string;
  status: "invited" | "active" | "disabled";
  isOwner: boolean;
  userDisabled: boolean;
}

export interface PlatformMerchantDetail {
  id: string;
  name: string;
  slug: string;
  status: MerchantStatus;
  statusReason: string | null;
  statusChangedAt: Date | null;
  createdAt: Date;
  /** The platform admin's switch for the agent and the merchant's own (AGT-11). */
  agentAdminEnabled: boolean;
  agentStudioEnabled: boolean;
  stores: PlatformStore[];
  members: PlatformMember[];
  openInvites: { id: string; email: string; roleName: string; expiresAt: Date; expired: boolean }[];
}

export async function getPlatformMerchant(db: Kysely<DB>, slug: string, now = new Date()): Promise<PlatformMerchantDetail | null> {
  const merchant = await db
    .selectFrom("merchants")
    .select(["id", "name", "slug", "status", "status_reason", "status_changed_at", "created_at", "agent_admin_enabled", "agent_studio_enabled"])
    .where("slug", "=", slug)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!merchant) return null;
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const [stores, members, invites] = await Promise.all([
    db
      .selectFrom("stores as s")
      .leftJoin("store_settings as ss", "ss.store_id", "s.id")
      .select((eb) => [
        "s.id",
        "s.code",
        "s.name",
        "s.address",
        "s.is_active",
        "s.plan",
        "ss.is_paused",
        "ss.paused_until",
        eb
          .selectFrom("store_channels as c")
          .select((inner) => inner.fn.agg<string[]>("array_agg", ["c.channel"]).as("channels"))
          .whereRef("c.store_id", "=", "s.id")
          .where("c.is_enabled", "=", true)
          .as("channels"),
        eb
          .selectFrom("dining_tables as t")
          .select((inner) => inner.fn.countAll<string>().as("n"))
          .whereRef("t.store_id", "=", "s.id")
          .where("t.is_active", "=", true)
          .as("tables"),
        eb
          .selectFrom("ordering_devices as d")
          .select((inner) => inner.fn.countAll<string>().as("n"))
          .whereRef("d.store_id", "=", "s.id")
          .where("d.status", "=", "active")
          .as("devices"),
        eb
          .selectFrom("orders as o")
          .select((inner) => inner.fn.countAll<string>().as("n"))
          .whereRef("o.store_id", "=", "s.id")
          .where("o.placed_at", ">=", since)
          .where("o.status", "in", SALE_STATUSES)
        .where(realOrder("o"))
          .as("orders_7d"),
      ])
      .where("s.merchant_id", "=", merchant.id)
      .where("s.deleted_at", "is", null)
      .orderBy("s.is_active", "desc")
      .orderBy("s.name")
      .execute(),
    db
      .selectFrom("memberships as ms")
      .innerJoin("users as u", "u.id", "ms.user_id")
      .innerJoin("roles as r", "r.id", "ms.role_id")
      .select(["u.id", "u.full_name", "u.email", "u.disabled_at", "r.name as role_name", "r.is_system", "ms.status"])
      .where("ms.merchant_id", "=", merchant.id)
      .where("ms.is_platform_support", "=", false)
      .orderBy(sql`case ms.status when 'active' then 0 when 'invited' then 1 else 2 end`)
      .orderBy("r.is_system", "desc")
      .orderBy("u.full_name")
      .execute(),
    db
      .selectFrom("staff_invites as i")
      .innerJoin("roles as r", "r.id", "i.role_id")
      .select(["i.id", "i.email", "i.expires_at", "r.name as role_name"])
      .where("i.merchant_id", "=", merchant.id)
      .where("i.accepted_at", "is", null)
      .where("i.revoked_at", "is", null)
      .orderBy("i.created_at", "desc")
      .execute(),
  ]);
  return {
    id: merchant.id,
    name: merchant.name,
    slug: merchant.slug,
    status: merchant.status as MerchantStatus,
    statusReason: merchant.status_reason,
    statusChangedAt: merchant.status_changed_at ? new Date(merchant.status_changed_at) : null,
    createdAt: new Date(merchant.created_at),
    agentAdminEnabled: merchant.agent_admin_enabled,
    agentStudioEnabled: merchant.agent_studio_enabled,
    stores: stores.map((s) => ({
      id: s.id,
      code: s.code,
      name: s.name,
      address: s.address,
      isActive: s.is_active,
      plan: s.plan === "emas" ? "emas" : "silver",
      // A pause with an end time is over once it passes; nothing resets is_paused then.
      isPaused: isPausedNow(Boolean(s.is_paused), s.paused_until ? new Date(s.paused_until) : null, now),
      channels: (s.channels ?? []).sort(),
      tableCount: Number(s.tables ?? 0),
      deviceCount: Number(s.devices ?? 0),
      orders7d: Number(s.orders_7d ?? 0),
    })),
    members: members.map((m) => ({
      userId: m.id,
      fullName: m.full_name,
      email: m.email,
      roleName: m.role_name,
      status: m.status as PlatformMember["status"],
      isOwner: m.is_system && m.role_name === "Owner",
      userDisabled: Boolean(m.disabled_at),
    })),
    openInvites: invites.map((i) => ({
      id: i.id,
      email: i.email,
      roleName: i.role_name,
      expiresAt: new Date(i.expires_at),
      expired: new Date(i.expires_at) <= now,
    })),
  };
}

// ---------------------------------------------------------------- input

export interface NewMerchantInput {
  name: string;
  slug: string | null;
  storeName: string | null;
  storeCode: string;
  ownerEmail: string;
  ownerName: string | null;
}

export function parseSlug(raw: string): string {
  const slug = raw.trim().toLowerCase();
  if (!SLUG.test(slug)) throw new PlatformError("Alamat link 1–48 huruf kecil, angka atau tanda minus, tidak diawali atau diakhiri minus.");
  if (RESERVED_SLUGS.has(slug)) throw new PlatformError("Alamat link itu dipakai sistem. Pilih yang lain.");
  return slug;
}

function parseMerchantName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > 120) throw new PlatformError("Isi nama merchant, paling panjang 120 karakter.");
  return name;
}

export function parseNewMerchant(form: {
  name?: string;
  slug?: string;
  storeName?: string;
  storeCode?: string;
  ownerEmail?: string;
  ownerName?: string;
}): NewMerchantInput {
  const name = parseMerchantName(form.name ?? "");
  const slug = (form.slug ?? "").trim() ? parseSlug(form.slug!) : null;
  const storeName = (form.storeName ?? "").trim().replace(/\s+/g, " ") || null;
  if (storeName && storeName.length > 120) throw new PlatformError("Nama toko maksimal 120 karakter.");
  const storeCode = ((form.storeCode ?? "").trim() || "UTAMA").toUpperCase();
  if (!/^[A-Z0-9_-]{1,32}$/.test(storeCode)) throw new PlatformError("Kode toko 1–32 huruf, angka, - atau _.");
  const ownerEmail = normalizeEmail(form.ownerEmail ?? "");
  if (!ownerEmail || ownerEmail.length > 320 || !EMAIL.test(ownerEmail)) throw new PlatformError("Format email pemilik belum benar.");
  const ownerName = (form.ownerName ?? "").trim().replace(/\s+/g, " ") || null;
  if (ownerName && ownerName.length > 120) throw new PlatformError("Nama pemilik paling panjang 120 karakter.");
  return { name, slug, storeName, storeCode, ownerEmail, ownerName };
}

// ---------------------------------------------------------------- merchants

export interface OwnerLink {
  token: string;
  expiresAt: Date;
}

/**
 * Adds a merchant for a client with the same defaults as sign-up, and an Owner invite link for the
 * client. The platform admin gets a support membership in it, so they can set it up before the owner
 * joins. A chosen slug must be free; without one, the name decides it.
 */
export async function createMerchantForClient(
  db: Kysely<DB>,
  adminId: string,
  input: NewMerchantInput,
  now = new Date(),
): Promise<{ merchantId: string; slug: string; ownerLink: OwnerLink }> {
  try {
    const created = await db.transaction().execute(async (trx) => {
      const slug = input.slug ?? (await freeSlug(trx, slugify(input.name)));
      if (RESERVED_SLUGS.has(slug)) throw new PlatformError("Alamat link itu dipakai sistem. Isi alamat link sendiri.");
      const seeded = await seedMerchant(trx, {
        name: input.name,
        slug,
        storeName: input.storeName ?? input.name,
        storeCode: input.storeCode,
      });
      const token = newSessionToken();
      const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
      await trx
        .insertInto("staff_invites")
        .values({
          merchant_id: seeded.merchantId,
          email: input.ownerEmail,
          full_name: input.ownerName,
          role_id: seeded.ownerRoleId,
          store_ids: null,
          token_hash: hashSessionToken(token),
          invited_by: null,
          created_at: now,
          expires_at: expiresAt,
        })
        .execute();
      await platformAudit(
        trx,
        adminId,
        { action: "merchant_created", merchantId: seeded.merchantId, storeId: seeded.storeId, detail: { name: input.name, slug, owner_email: input.ownerEmail } },
        now,
      );
      // In the same transaction, so a failure here cannot leave a merchant behind with an owner link
      // nobody received.
      await ensureSupportMembership(trx, adminId, seeded.merchantId, now);
      return { merchantId: seeded.merchantId, slug, ownerLink: { token, expiresAt } };
    });
    return created;
  } catch (error) {
    const pg = error as { code?: string; constraint?: string };
    if (pg.code === "23505" && pg.constraint === "merchants_slug_key") throw new PlatformError("Alamat link itu sudah dipakai merchant lain.");
    throw error;
  }
}

function checkMerchantId(merchantId: string): void {
  if (!isUuid(merchantId)) throw new PlatformError("Merchant tidak ditemukan.");
}

/** Renames a merchant. The slug stays: it is in every printed QR code and shared link. */
export async function renameMerchant(db: Kysely<DB>, adminId: string, merchantId: string, rawName: string, now = new Date()): Promise<void> {
  checkMerchantId(merchantId);
  const name = parseMerchantName(rawName);
  await db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom("merchants")
      .select(["name"])
      .where("id", "=", merchantId)
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!before) throw new PlatformError("Merchant tidak ditemukan.");
    if (before.name === name) return;
    // A main brand with no name of its own shows the merchant's, so the new name must not be another
    // brand's (#146, review of #287). Same lock as the brand writers and the triggers of 0061/0064.
    if (name.trim().toLowerCase() !== before.name.trim().toLowerCase()) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`brand_names:${merchantId}`}, 0))`.execute(trx);
      const taken = await trx
        .selectFrom("brands as b")
        .leftJoin("merchant_brand as mb", "mb.merchant_id", "b.merchant_id")
        .select("b.id")
        .where("b.merchant_id", "=", merchantId)
        .where("mb.brand_name", "is", null)
        .where(sql<boolean>`lower(btrim(b.brand_name)) = lower(btrim(${name}))`)
        .executeTakeFirst();
      if (taken) throw new PlatformError(`Nama "${name}" sudah dipakai brand lain di merchant ini, dan brand utamanya memakai nama merchant.`);
    }
    await trx.updateTable("merchants").set({ name, updated_at: now }).where("id", "=", merchantId).execute();
    await platformAudit(trx, adminId, { action: "merchant_updated", merchantId, detail: { from: before.name, to: name } }, now);
  });
}

/**
 * Suspends, closes or reactivates a merchant. While it is not active its staff cannot open Studio or
 * Counter and guests cannot order; platform admins still can open it. A reason is required to stop one.
 */
export async function setMerchantStatus(
  db: Kysely<DB>,
  adminId: string,
  merchantId: string,
  status: MerchantStatus,
  rawReason: string,
  now = new Date(),
): Promise<void> {
  checkMerchantId(merchantId);
  if (!MERCHANT_STATUSES.includes(status)) throw new PlatformError("Status tidak dikenal.");
  const reason = rawReason.trim().replace(/\s+/g, " ") || null;
  if (status !== "active" && !reason) throw new PlatformError("Tulis alasannya, supaya admin lain tahu kenapa merchant ini dihentikan.");
  if (reason && reason.length > 300) throw new PlatformError("Alasan paling panjang 300 karakter.");
  await db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom("merchants")
      .select(["status", "status_reason"])
      .where("id", "=", merchantId)
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!before) throw new PlatformError("Merchant tidak ditemukan.");
    if (before.status === status && before.status_reason === (status === "active" ? null : reason)) return;
    await trx
      .updateTable("merchants")
      .set({ status, status_reason: status === "active" ? null : reason, status_changed_at: now, updated_at: now })
      .where("id", "=", merchantId)
      .execute();
    if (status !== "active") {
      // Staff are signed out of Counter at once; their Studio pages stop working on the next request.
      await trx
        .updateTable("counter_sessions")
        .set({ revoked_at: now })
        .where("revoked_at", "is", null)
        .where("membership_id", "in", (eb) =>
          eb.selectFrom("memberships").select("id").where("merchant_id", "=", merchantId).where("is_platform_support", "=", false),
        )
        .execute();
    }
    await platformAudit(
      trx,
      adminId,
      { action: "merchant_status_changed", merchantId, detail: { from: before.status, to: status, reason } },
      now,
    );
  });
}

/** A new Owner invite link for a merchant, for a client who lost theirs or a new owner. */
export async function inviteOwner(
  db: Kysely<DB>,
  adminId: string,
  merchantId: string,
  form: { email?: string; fullName?: string },
  now = new Date(),
): Promise<OwnerLink> {
  checkMerchantId(merchantId);
  const email = normalizeEmail(form.email ?? "");
  if (!email || email.length > 320 || !EMAIL.test(email)) throw new PlatformError("Format email belum benar.");
  const fullName = (form.fullName ?? "").trim().replace(/\s+/g, " ") || null;
  if (fullName && fullName.length > 120) throw new PlatformError("Nama paling panjang 120 karakter.");
  return db.transaction().execute(async (trx) => {
    const owner = await trx
      .selectFrom("roles")
      .select("id")
      .where("merchant_id", "=", merchantId)
      .where("name", "=", "Owner")
      .where("is_system", "=", true)
      .where("is_platform", "=", false)
      .executeTakeFirst();
    if (!owner) throw new PlatformError("Merchant ini tidak punya peran Owner.");
    const member = await trx
      .selectFrom("memberships as ms")
      .innerJoin("users as u", "u.id", "ms.user_id")
      .select(["ms.status", "ms.role_id", "ms.is_platform_support"])
      .where("ms.merchant_id", "=", merchantId)
      .where("u.email", "=", email)
      .executeTakeFirst();
    if (member?.status === "active" && !member.is_platform_support && member.role_id === owner.id) {
      throw new PlatformError(`${email} sudah menjadi Owner di merchant ini.`);
    }
    if (member?.status === "active" && !member.is_platform_support) {
      throw new PlatformError(`${email} sudah menjadi staf di merchant ini. Ubah perannya lewat Studio merchant, menu Staf.`);
    }
    await trx
      .updateTable("staff_invites")
      .set({ revoked_at: now })
      .where("merchant_id", "=", merchantId)
      .where("email", "=", email)
      .where("accepted_at", "is", null)
      .where("revoked_at", "is", null)
      .execute();
    const token = newSessionToken();
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
    const invite = await trx
      .insertInto("staff_invites")
      .values({
        merchant_id: merchantId,
        email,
        full_name: fullName,
        role_id: owner.id,
        store_ids: null,
        token_hash: hashSessionToken(token),
        invited_by: null,
        created_at: now,
        expires_at: expiresAt,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await platformAudit(trx, adminId, { action: "owner_invited", merchantId, detail: { email, invite_id: invite.id } }, now);
    return { token, expiresAt };
  });
}

// ---------------------------------------------------------------- stores

export function parsePlatformStore(form: { name?: string; code?: string; address?: string; phone?: string; timezone?: string }): StoreInput {
  try {
    return parseStoreInput({
      name: form.name ?? "",
      code: form.code ?? "",
      address: form.address ?? "",
      phone: form.phone ?? "",
      timezone: form.timezone ?? "",
      isActive: true,
    });
  } catch (error) {
    if (error instanceof StoreConfigError) throw new PlatformError(error.message);
    throw error;
  }
}

/** Adds a store to any merchant, with the same channels a merchant's own new store gets. */
export async function createPlatformStore(
  db: Kysely<DB>,
  adminId: string,
  merchantId: string,
  input: StoreInput,
  now = new Date(),
): Promise<string> {
  checkMerchantId(merchantId);
  const membershipId = await ensureSupportMembership(db, adminId, merchantId, now);
  try {
    return await db.transaction().execute(async (trx) => {
      const merchant = await trx.selectFrom("merchants").select("id").where("id", "=", merchantId).where("deleted_at", "is", null).executeTakeFirst();
      if (!merchant) throw new PlatformError("Merchant tidak ditemukan.");
      const store = await trx
        .insertInto("stores")
        .values({
          merchant_id: merchantId,
          code: input.code,
          name: input.name,
          address: input.address,
          phone: input.phone,
          timezone: input.timezone,
          is_active: true,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("store_channels")
        .values(starterChannels(store.id, await starterTiming(trx, merchantId)))
        .execute();
      await audit(trx, { merchantId, membershipId }, "stores", store.id, undefined, input);
      await platformAudit(trx, adminId, { action: "store_created", merchantId, storeId: store.id, detail: { code: input.code, name: input.name } }, now);
      return store.id;
    });
  } catch (error) {
    const pg = error as { code?: string; constraint?: string };
    if (pg.code === "23505" && pg.constraint === "stores_merchant_id_code_key") throw new PlatformError("Kode toko sudah dipakai toko lain di merchant ini.");
    throw error;
  }
}

/** Turns a store on or off. The last active store of a merchant cannot be turned off; suspend the merchant instead. */
export async function setPlatformStoreActive(
  db: Kysely<DB>,
  adminId: string,
  merchantId: string,
  storeId: string,
  active: boolean,
  now = new Date(),
): Promise<void> {
  checkMerchantId(merchantId);
  if (!isUuid(storeId)) throw new PlatformError("Toko tidak ditemukan.");
  const membershipId = await ensureSupportMembership(db, adminId, merchantId, now);
  await db.transaction().execute(async (trx) => {
    const store = await trx
      .selectFrom("stores")
      .select(["id", "is_active"])
      .where("id", "=", storeId)
      .where("merchant_id", "=", merchantId)
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!store) throw new PlatformError("Toko tidak ditemukan.");
    if (store.is_active === active) return;
    if (!active) {
      const others = await trx
        .selectFrom("stores")
        .select("id")
        .where("merchant_id", "=", merchantId)
        .where("id", "!=", storeId)
        .where("is_active", "=", true)
        .where("deleted_at", "is", null)
        .executeTakeFirst();
      if (!others) throw new PlatformError("Ini toko aktif terakhir merchant ini. Untuk menghentikan semuanya, tangguhkan merchant-nya.");
    }
    await trx.updateTable("stores").set({ is_active: active, updated_at: now }).where("id", "=", storeId).execute();
    await audit(trx, { merchantId, membershipId }, "stores", storeId, { is_active: store.is_active }, { is_active: active });
    await platformAudit(trx, adminId, { action: "store_active_changed", merchantId, storeId, detail: { active } }, now);
  });
}

export const STORE_PLANS = ["silver", "emas"] as const;
export type StorePlan = (typeof STORE_PLANS)[number];
export const STORE_PLAN_LABEL: Record<StorePlan, string> = { silver: "Silver", emas: "Emas" };

/** Moves a store to Silver or Emas. Emas carries the agent; billing is separate (ADM-05). Audited like any platform change. */
export async function setPlatformStorePlan(db: Kysely<DB>, adminId: string, merchantId: string, storeId: string, plan: string, now = new Date()): Promise<void> {
  checkMerchantId(merchantId);
  if (!isUuid(storeId)) throw new PlatformError("Toko tidak ditemukan.");
  if (!(STORE_PLANS as readonly string[]).includes(plan)) throw new PlatformError("Paket tidak dikenal.");
  const membershipId = await ensureSupportMembership(db, adminId, merchantId, now);
  await db.transaction().execute(async (trx) => {
    const store = await trx.selectFrom("stores").select(["id", "plan"]).where("id", "=", storeId).where("merchant_id", "=", merchantId).where("deleted_at", "is", null).forUpdate().executeTakeFirst();
    if (!store) throw new PlatformError("Toko tidak ditemukan.");
    if (store.plan === plan) return;
    await trx.updateTable("stores").set({ plan, updated_at: now }).where("id", "=", storeId).where("merchant_id", "=", merchantId).execute();
    await audit(trx, { merchantId, membershipId }, "stores", storeId, { plan: store.plan }, { plan });
    await platformAudit(trx, adminId, { action: "store_plan_changed", merchantId, storeId, detail: { from: store.plan, to: plan } }, now);
  });
}

/** The platform's own switch for the agent (AGT-11): off here means off whatever the merchant chooses. Audited like any platform change. */
export async function setPlatformAgentSwitch(db: Kysely<DB>, adminId: string, merchantId: string, enabled: boolean, now = new Date()): Promise<void> {
  checkMerchantId(merchantId);
  const membershipId = await ensureSupportMembership(db, adminId, merchantId, now);
  await db.transaction().execute(async (trx) => {
    const merchant = await trx.selectFrom("merchants").select(["id", "agent_admin_enabled"]).where("id", "=", merchantId).where("deleted_at", "is", null).forUpdate().executeTakeFirst();
    if (!merchant) throw new PlatformError("Merchant tidak ditemukan.");
    if (merchant.agent_admin_enabled === enabled) return;
    await trx.updateTable("merchants").set({ agent_admin_enabled: enabled, updated_at: now }).where("id", "=", merchantId).execute();
    await audit(trx, { merchantId, membershipId }, "merchants", merchantId, { agent_admin_enabled: merchant.agent_admin_enabled }, { agent_admin_enabled: enabled });
    await platformAudit(trx, adminId, { action: "agent_admin_switched", merchantId, detail: { enabled } }, now);
  });
}
