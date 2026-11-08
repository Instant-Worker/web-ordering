import "server-only";
import { sql, type Kysely, type Transaction } from "kysely";
import { hashPassword, passwordProblem } from "@/server/auth/password";
import { normalizeEmail } from "@/server/auth/policy";
import { hashSessionToken, newSessionToken } from "@/server/auth/tokens";
import { consumeRate, rateAvailable } from "@/server/limits";
import type { DB } from "@/server/db/types";
import { normalizePhone } from "@/lib/contact";
import { audit, type Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { accessibleStoreIds } from "@/server/stores/access";

/**
 * Servana Studio staff: members, invite links and roles (ADR-024).
 *
 * Nobody hands out more than they hold. A staff manager can only give a role whose permissions they
 * have themselves, only manage members whose role is no stronger than theirs, and, when limited to some
 * stores, only give those stores. Nobody changes their own role, stores or access, so the last owner
 * cannot lock the merchant out.
 */

export class StaffError extends Error {}

type Db = Kysely<DB> | Transaction<DB>;

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface StaffMember {
  membershipId: string;
  userId: string;
  fullName: string;
  email: string;
  roleId: string;
  roleName: string;
  status: "invited" | "active" | "disabled";
  /** Null when the member works in every store. */
  storeIds: string[] | null;
  lastActiveAt: Date | null;
  /** They set an approval PIN for Counter (#158). */
  pinSet: boolean;
  /** Optional, E.164. Counter numbers that match it are flagged in the shift anomaly check (#612). */
  phone: string | null;
}

export interface StaffInvite {
  id: string;
  email: string;
  fullName: string | null;
  roleId: string;
  roleName: string;
  storeIds: string[] | null;
  createdAt: Date;
  expiresAt: Date;
  expired: boolean;
  /** What happened to the email with the latest link; null when none was tried (invites from before #630c). */
  emailStatus: "sent" | "failed" | "off" | null;
}

export interface StaffRole {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissions: string[];
  members: number;
  invites: number;
}

export interface PermissionGroup {
  module: string;
  permissions: { code: string; description: string }[];
}

// ---------------------------------------------------------------- reading

/**
 * The merchant's staff. With `storeIds` (a viewer limited to some stores) only people who work at
 * one of those stores are listed; merchant-wide staff and other stores' staff stay private.
 */
export async function listStaff(db: Db, merchantId: string, storeIds: ReadonlySet<string> | null = null): Promise<StaffMember[]> {
  const [members, stores] = await Promise.all([
    db
      .selectFrom("memberships as ms")
      .innerJoin("users as u", "u.id", "ms.user_id")
      .innerJoin("roles as r", "r.id", "ms.role_id")
      .leftJoin(
        (eb) =>
          eb
            .selectFrom("user_sessions")
            .select(["user_id", (e) => e.fn.max("last_seen_at").as("last_seen_at")])
            .groupBy("user_id")
            .as("seen"),
        (join) => join.onRef("seen.user_id", "=", "u.id"),
      )
      .select([
        "ms.id",
        "u.id as userId",
        "u.full_name",
        "u.email",
        "r.id as roleId",
        "r.name as roleName",
        "ms.status",
        "ms.phone",
        "seen.last_seen_at",
        sql<boolean>`ms.pin_hash IS NOT NULL`.as("pin_set"),
      ])
      .where("ms.merchant_id", "=", merchantId)
      // Platform admins' support access is not staff (ADR-033).
      .where("ms.is_platform_support", "=", false)
      .orderBy(sql`case ms.status when 'active' then 0 when 'invited' then 1 else 2 end`)
      .orderBy("u.full_name")
      .execute(),
    db.selectFrom("membership_stores").select(["membership_id", "store_id"]).where("merchant_id", "=", merchantId).execute(),
  ]);
  const visible = members.filter(
    (m) => !storeIds || stores.some((s) => s.membership_id === m.id && storeIds.has(s.store_id)),
  );
  return visible.map((m) => {
    const own = stores.filter((s) => s.membership_id === m.id).map((s) => s.store_id);
    return {
      membershipId: m.id,
      userId: m.userId,
      fullName: m.full_name,
      email: m.email,
      roleId: m.roleId,
      roleName: m.roleName,
      status: m.status as StaffMember["status"],
      storeIds: own.length ? own.sort() : null,
      lastActiveAt: m.last_seen_at ? new Date(m.last_seen_at as string | Date) : null,
      pinSet: m.pin_set,
      phone: m.phone,
    };
  });
}

/** Open invites; a viewer limited to some stores sees only invites for those stores. */
export async function listInvites(
  db: Db,
  merchantId: string,
  now = new Date(),
  storeIds: ReadonlySet<string> | null = null,
): Promise<StaffInvite[]> {
  const rows = await db
    .selectFrom("staff_invites as i")
    .innerJoin("roles as r", "r.id", "i.role_id")
    .select(["i.id", "i.email", "i.full_name", "i.role_id", "r.name as role_name", "i.store_ids", "i.created_at", "i.expires_at", "i.email_status"])
    .where("i.merchant_id", "=", merchantId)
    .where("i.accepted_at", "is", null)
    .where("i.revoked_at", "is", null)
    .orderBy("i.created_at", "desc")
    .execute();
  const visible = rows.filter((r) => !storeIds || (r.store_ids?.length && r.store_ids.every((id) => storeIds.has(id))));
  return visible.map((r) => ({
    id: r.id,
    email: r.email,
    fullName: r.full_name,
    roleId: r.role_id,
    roleName: r.role_name,
    storeIds: r.store_ids,
    createdAt: new Date(r.created_at),
    expiresAt: new Date(r.expires_at),
    expired: new Date(r.expires_at) <= now,
    emailStatus: r.email_status as StaffInvite["emailStatus"],
  }));
}

export async function listRoles(db: Db, merchantId: string): Promise<StaffRole[]> {
  const [roles, grants, members, invites] = await Promise.all([
    db
      .selectFrom("roles")
      .select(["id", "name", "description", "is_system"])
      .where("merchant_id", "=", merchantId)
      .where("is_platform", "=", false)
      .orderBy("is_system", "desc")
      .orderBy("name")
      .execute(),
    db
      .selectFrom("role_permissions as rp")
      .innerJoin("roles as r", "r.id", "rp.role_id")
      .select(["rp.role_id", "rp.permission_code"])
      .where("r.merchant_id", "=", merchantId)
      .execute(),
    db
      .selectFrom("memberships")
      .select(["role_id", (eb) => eb.fn.countAll<string>().as("n")])
      .where("merchant_id", "=", merchantId)
      .where("status", "!=", "disabled")
      .where("is_platform_support", "=", false)
      .groupBy("role_id")
      .execute(),
    db
      .selectFrom("staff_invites")
      .select(["role_id", (eb) => eb.fn.countAll<string>().as("n")])
      .where("merchant_id", "=", merchantId)
      .where("accepted_at", "is", null)
      .where("revoked_at", "is", null)
      .groupBy("role_id")
      .execute(),
  ]);
  return roles.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    isSystem: r.is_system,
    permissions: grants
      .filter((g) => g.role_id === r.id)
      .map((g) => g.permission_code)
      .sort(),
    members: Number(members.find((m) => m.role_id === r.id)?.n ?? 0),
    invites: Number(invites.find((m) => m.role_id === r.id)?.n ?? 0),
  }));
}

/**
 * Studio's words for permissions whose stored description predates the CRM vocabulary (spec §5;
 * QA on #551): level, not tier; kelompok pelanggan, not segmen; promo, not kampanye. Shown in place
 * of the description in the permissions table, which a migration would otherwise have to rewrite.
 */
export const PERMISSION_LABELS: Readonly<Record<string, string>> = {
  "crm.read": "Lihat pelanggan, poin, voucher, dan penilaian tamu",
  "crm.write": "Atur program poin, level, voucher, kelompok pelanggan, dan saran tambahan",
  "crm.campaign": "Kirim promo dan pesan WhatsApp atau email ke pelanggan",
};

export async function listPermissionGroups(db: Db): Promise<PermissionGroup[]> {
  const rows = await db.selectFrom("permissions").select(["code", "module", "description"]).orderBy("module").orderBy("code").execute();
  const groups = new Map<string, PermissionGroup>();
  for (const row of rows) {
    const group = groups.get(row.module) ?? { module: row.module, permissions: [] };
    group.permissions.push({ code: row.code, description: PERMISSION_LABELS[row.code] ?? row.description });
    groups.set(row.module, group);
  }
  return [...groups.values()];
}

// ---------------------------------------------------------------- the actor's reach

interface Reach {
  permissions: Set<string>;
  /** Null when the actor works in every store. */
  stores: Set<string> | null;
}

async function reach(trx: Transaction<DB>, actor: Actor): Promise<Reach> {
  if (!actor.membershipId) {
    const all = await trx.selectFrom("permissions").select("code").execute();
    return { permissions: new Set(all.map((p) => p.code)), stores: null };
  }
  const membership = await trx
    .selectFrom("memberships as ms")
    .innerJoin("users as u", "u.id", "ms.user_id")
    .select(["ms.role_id", "ms.status", "ms.is_platform_support", "u.is_platform_admin"])
    .where("ms.id", "=", actor.membershipId)
    .where("ms.merchant_id", "=", actor.merchantId)
    .executeTakeFirst();
  if (!membership || membership.status !== "active") throw new StaffError("Akun Anda tidak punya izin untuk perubahan ini.");
  // A platform admin's support membership holds every permission in every store, and only while its
  // user is still a platform admin (it is also disabled when they stop being one, ADR-033).
  if (membership.is_platform_support) {
    if (!membership.is_platform_admin) throw new StaffError("Akun Anda tidak punya izin untuk perubahan ini.");
    const all = await trx.selectFrom("permissions").select("code").execute();
    return { permissions: new Set(all.map((p) => p.code)), stores: null };
  }
  const [grants, stores] = await Promise.all([
    trx.selectFrom("role_permissions").select("permission_code").where("role_id", "=", membership.role_id).execute(),
    accessibleStoreIds(trx, actor.merchantId, actor.membershipId),
  ]);
  const permissions = new Set(grants.map((g) => g.permission_code));
  if (!permissions.has("staff.manage")) throw new StaffError("Akun Anda tidak punya izin untuk perubahan ini.");
  return { permissions, stores };
}

async function rolePermissions(trx: Transaction<DB>, roleId: string): Promise<string[]> {
  return (await trx.selectFrom("role_permissions").select("permission_code").where("role_id", "=", roleId).execute()).map(
    (r) => r.permission_code,
  );
}

async function lockRole(trx: Transaction<DB>, actor: Actor, roleId: string) {
  if (!isUuid(roleId)) throw new StaffError("Pilih peran.");
  const role = await trx
    .selectFrom("roles")
    .select(["id", "name", "description", "is_system"])
    .where("id", "=", roleId)
    .where("merchant_id", "=", actor.merchantId)
    .where("is_platform", "=", false)
    .forUpdate()
    .executeTakeFirst();
  if (!role) throw new StaffError("Peran tidak ditemukan.");
  return role;
}

function assertWithin(r: Reach, permissions: Iterable<string>, message: string) {
  for (const code of permissions) if (!r.permissions.has(code)) throw new StaffError(message);
}

/** Checks the stores given to a member: real stores of the merchant, and within the actor's own. */
async function checkStores(trx: Transaction<DB>, actor: Actor, r: Reach, storeIds: string[] | null): Promise<string[] | null> {
  if (storeIds === null) {
    if (r.stores) throw new StaffError("Anda hanya bisa memberi akses ke toko yang Anda pegang. Pilih tokonya.");
    return null;
  }
  const unique = [...new Set(storeIds)].sort();
  if (!unique.length) throw new StaffError("Pilih minimal satu toko, atau semua toko.");
  if (unique.some((id) => !isUuid(id))) throw new StaffError("Toko tidak ditemukan.");
  const found = await trx
    .selectFrom("stores")
    .select("id")
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "in", unique)
    .where("deleted_at", "is", null)
    .execute();
  if (found.length !== unique.length) throw new StaffError("Toko tidak ditemukan.");
  if (r.stores && unique.some((id) => !r.stores!.has(id))) throw new StaffError("Anda hanya bisa memberi akses ke toko yang Anda pegang.");
  return unique;
}

async function replaceMemberStores(trx: Transaction<DB>, merchantId: string, membershipId: string, storeIds: string[] | null) {
  await trx.deleteFrom("membership_stores").where("membership_id", "=", membershipId).execute();
  if (storeIds?.length) {
    await trx
      .insertInto("membership_stores")
      .values(storeIds.map((store_id) => ({ membership_id: membershipId, merchant_id: merchantId, store_id })))
      .execute();
  }
}

// ---------------------------------------------------------------- invites

export interface InviteInput {
  email: string;
  fullName: string | null;
  roleId: string;
  storeIds: string[] | null;
}

export function parseInviteInput(form: {
  email?: string;
  fullName?: string;
  roleId?: string;
  allStores?: boolean;
  storeIds?: string[];
}): InviteInput {
  const email = normalizeEmail(form.email ?? "");
  if (!email || email.length > 320 || !EMAIL.test(email)) throw new StaffError("Format email belum benar.");
  const fullName = (form.fullName ?? "").trim().replace(/\s+/g, " ") || null;
  if (fullName && fullName.length > 120) throw new StaffError("Nama paling panjang 120 karakter.");
  return { email, fullName, roleId: form.roleId ?? "", storeIds: form.allStores ? null : (form.storeIds ?? []) };
}

/**
 * Makes an invite link for one email. The token is returned once, for Studio to show and copy; only its
 * hash is kept. An open invite for the same email is replaced.
 */
export async function createInvite(db: Kysely<DB>, actor: Actor, input: InviteInput, now = new Date()) {
  return db.transaction().execute(async (trx) => {
    const r = await reach(trx, actor);
    const role = await lockRole(trx, actor, input.roleId);
    assertWithin(r, await rolePermissions(trx, role.id), "Anda tidak bisa memberi peran dengan izin yang tidak Anda punya.");
    const storeIds = await checkStores(trx, actor, r, input.storeIds);

    const member = await trx
      .selectFrom("memberships as ms")
      .innerJoin("users as u", "u.id", "ms.user_id")
      .select(["ms.status", "ms.is_platform_support"])
      .where("ms.merchant_id", "=", actor.merchantId)
      .where("u.email", "=", input.email)
      .executeTakeFirst();
    if (member?.status === "active" && !member.is_platform_support) throw new StaffError(`${input.email} sudah menjadi staf. Ubah perannya di daftar staf.`);

    const replaced = await trx
      .updateTable("staff_invites")
      .set({ revoked_at: now })
      .where("merchant_id", "=", actor.merchantId)
      .where("email", "=", input.email)
      .where("accepted_at", "is", null)
      .where("revoked_at", "is", null)
      .returning("id")
      .execute();

    const token = newSessionToken();
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
    const invite = await trx
      .insertInto("staff_invites")
      .values({
        merchant_id: actor.merchantId,
        email: input.email,
        full_name: input.fullName,
        role_id: role.id,
        store_ids: storeIds,
        token_hash: hashSessionToken(token),
        invited_by: actor.membershipId,
        created_at: now,
        expires_at: expiresAt,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await audit(trx, actor, "staff_invites", invite.id, replaced.length ? { replaced: replaced.map((x) => x.id) } : undefined, {
      email: input.email,
      role: role.name,
      store_ids: storeIds,
    });
    return { inviteId: invite.id, token, expiresAt, email: input.email, fullName: input.fullName };
  });
}

async function lockInvite(trx: Transaction<DB>, actor: Actor, inviteId: string) {
  if (!isUuid(inviteId)) throw new StaffError("Undangan tidak ditemukan.");
  const invite = await trx
    .selectFrom("staff_invites")
    .selectAll()
    .where("id", "=", inviteId)
    .where("merchant_id", "=", actor.merchantId)
    .where("accepted_at", "is", null)
    .where("revoked_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (!invite) throw new StaffError("Undangan tidak ditemukan atau sudah dipakai.");
  return invite;
}

/** A new link for an open invite, for when the old one expired or was lost. The old link stops working. */
export async function renewInvite(db: Kysely<DB>, actor: Actor, inviteId: string, now = new Date()) {
  return db.transaction().execute(async (trx) => {
    const r = await reach(trx, actor);
    const invite = await lockInvite(trx, actor, inviteId);
    assertWithin(r, await rolePermissions(trx, invite.role_id), "Anda tidak bisa memberi peran dengan izin yang tidak Anda punya.");
    await checkStores(trx, actor, r, invite.store_ids);
    const token = newSessionToken();
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
    await trx
      .updateTable("staff_invites")
      // The new link has not been emailed yet.
      .set({ token_hash: hashSessionToken(token), expires_at: expiresAt, email_status: null, emailed_at: null })
      .where("id", "=", invite.id)
      .execute();
    await audit(trx, actor, "staff_invites", invite.id, { expires_at: invite.expires_at }, { expires_at: expiresAt, renewed: true });
    return { inviteId: invite.id, token, expiresAt, email: invite.email, fullName: invite.full_name };
  });
}

/** Notes what happened to the email with an invite's latest link. Only this merchant's open invite, and only for the link that was sent. */
export async function recordInviteEmail(
  db: Db,
  merchantId: string,
  inviteId: string,
  tokenHash: string,
  status: "sent" | "failed" | "off",
  now: Date,
): Promise<void> {
  await db
    .updateTable("staff_invites")
    .set({ email_status: status, emailed_at: now })
    .where("id", "=", inviteId)
    .where("merchant_id", "=", merchantId)
    .where("token_hash", "=", tokenHash)
    .where("accepted_at", "is", null)
    .where("revoked_at", "is", null)
    .execute();
}

export async function revokeInvite(db: Kysely<DB>, actor: Actor, inviteId: string, now = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const r = await reach(trx, actor);
    const invite = await lockInvite(trx, actor, inviteId);
    if (r.stores && (!invite.store_ids || invite.store_ids.some((id) => !r.stores!.has(id)))) {
      throw new StaffError("Undangan ini untuk toko yang tidak Anda pegang.");
    }
    assertWithin(r, await rolePermissions(trx, invite.role_id), "Undangan ini untuk peran dengan izin yang tidak Anda punya.");
    await trx.updateTable("staff_invites").set({ revoked_at: now }).where("id", "=", invite.id).execute();
    await audit(trx, actor, "staff_invites", invite.id, { email: invite.email }, { revoked: true });
  });
}

export type InviteView =
  | {
      state: "open";
      merchantName: string;
      merchantSlug: string;
      email: string;
      fullName: string | null;
      roleName: string;
      hasAccount: boolean;
      expiresAt: Date;
    }
  | { state: "expired" | "used" | "unknown" };

/** What the invite page shows for a link, without saying anything about links that do not exist. */
export async function readInvite(db: Db, token: string, now = new Date()): Promise<InviteView> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return { state: "unknown" };
  const invite = await db
    .selectFrom("staff_invites as i")
    .innerJoin("merchants as m", "m.id", "i.merchant_id")
    .innerJoin("roles as r", "r.id", "i.role_id")
    .select([
      "i.email",
      "i.full_name",
      "i.expires_at",
      "i.accepted_at",
      "i.revoked_at",
      "m.name as merchant_name",
      "m.slug",
      "m.deleted_at",
      "r.name as role_name",
    ])
    .where("i.token_hash", "=", hashSessionToken(token))
    .executeTakeFirst();
  if (!invite || invite.deleted_at) return { state: "unknown" };
  if (invite.accepted_at || invite.revoked_at) return { state: "used" };
  if (new Date(invite.expires_at) <= now) return { state: "expired" };
  const user = await db.selectFrom("users").select("id").where("email", "=", invite.email).executeTakeFirst();
  return {
    state: "open",
    merchantName: invite.merchant_name,
    merchantSlug: invite.slug,
    email: invite.email,
    fullName: invite.full_name,
    roleName: invite.role_name,
    hasAccount: Boolean(user),
    expiresAt: new Date(invite.expires_at),
  };
}

export type AcceptInput = { userId: string } | { fullName: string; password: string };

/**
 * Accepts an invite: a new person sets their name and password, someone with an account accepts while
 * signed in with the invited email. Returns the user to sign in and the merchant to open.
 */
export async function acceptInvite(db: Kysely<DB>, token: string, input: AcceptInput, now = new Date()) {
  let passwordHash: string | null = null;
  let fullName: string | null = null;
  if (!("userId" in input)) {
    fullName = input.fullName.trim().replace(/\s+/g, " ");
    if (!fullName || fullName.length > 120) throw new StaffError("Isi nama Anda, paling panjang 120 karakter.");
    const problem = passwordProblem(input.password);
    if (problem) throw new StaffError(problem);
    passwordHash = await hashPassword(input.password);
  }
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw new StaffError("Link undangan tidak berlaku.");

  return db.transaction().execute(async (trx) => {
    const invite = await trx
      .selectFrom("staff_invites as i")
      .innerJoin("merchants as m", "m.id", "i.merchant_id")
      .select([
        "i.id",
        "i.merchant_id",
        "i.email",
        "i.role_id",
        "i.store_ids",
        "i.expires_at",
        "i.accepted_at",
        "i.revoked_at",
        "m.slug",
        "m.deleted_at",
      ])
      .where("i.token_hash", "=", hashSessionToken(token))
      .forUpdate(["i"])
      .executeTakeFirst();
    if (!invite || invite.deleted_at || invite.accepted_at || invite.revoked_at) throw new StaffError("Link undangan tidak berlaku.");
    if (new Date(invite.expires_at) <= now) throw new StaffError("Link undangan sudah kedaluwarsa. Minta link baru ke pemilik toko.");

    let userId: string;
    if ("userId" in input) {
      const user = await trx.selectFrom("users").select(["id", "email", "disabled_at"]).where("id", "=", input.userId).executeTakeFirst();
      if (!user || user.disabled_at) throw new StaffError("Akun tidak ditemukan.");
      if (user.email !== invite.email) throw new StaffError(`Undangan ini untuk ${invite.email}. Keluar lalu masuk dengan email itu.`);
      userId = user.id;
    } else {
      const existing = await trx.selectFrom("users").select("id").where("email", "=", invite.email).executeTakeFirst();
      if (existing) throw new StaffError("Email ini sudah punya akun Servana. Masuk dulu untuk menerima undangan.");
      const user = await trx
        .insertInto("users")
        .values({ email: invite.email, full_name: fullName!, password_hash: passwordHash, password_changed_at: now })
        .returning("id")
        .executeTakeFirstOrThrow();
      userId = user.id;
    }

    const membership = await trx
      .selectFrom("memberships")
      .select(["id", "status", "role_id", "is_platform_support"])
      .where("merchant_id", "=", invite.merchant_id)
      .where("user_id", "=", userId)
      .forUpdate()
      .executeTakeFirst();
    let membershipId: string;
    if (membership) {
      if (membership.status === "active" && !membership.is_platform_support) throw new StaffError("Anda sudah menjadi staf di sini.");
      // A platform admin invited as staff keeps the membership they had as support, now as real staff.
      await trx
        .updateTable("memberships")
        .set({ role_id: invite.role_id, status: "active", is_platform_support: false })
        .where("id", "=", membership.id)
        .execute();
      membershipId = membership.id;
    } else {
      const created = await trx
        .insertInto("memberships")
        .values({ user_id: userId, merchant_id: invite.merchant_id, role_id: invite.role_id, status: "active" })
        .returning("id")
        .executeTakeFirstOrThrow();
      membershipId = created.id;
    }
    await replaceMemberStores(trx, invite.merchant_id, membershipId, invite.store_ids);
    await trx.updateTable("staff_invites").set({ accepted_at: now, accepted_by: userId }).where("id", "=", invite.id).execute();
    await audit(
      trx,
      { merchantId: invite.merchant_id, membershipId },
      "memberships",
      membershipId,
      membership ? { status: membership.status, role_id: membership.role_id } : undefined,
      { status: "active", role_id: invite.role_id, store_ids: invite.store_ids, invite_id: invite.id },
    );
    return { userId, membershipId, merchantSlug: invite.slug };
  });
}

// ---------------------------------------------------------------- members

async function lockMember(trx: Transaction<DB>, actor: Actor, r: Reach, membershipId: string) {
  if (!isUuid(membershipId)) throw new StaffError("Staf tidak ditemukan.");
  if (membershipId === actor.membershipId) throw new StaffError("Anda tidak bisa mengubah akses Anda sendiri. Minta pemilik lain.");
  const member = await trx
    .selectFrom("memberships")
    .select(["id", "user_id", "role_id", "status"])
    .where("id", "=", membershipId)
    .where("merchant_id", "=", actor.merchantId)
    .where("is_platform_support", "=", false)
    .forUpdate()
    .executeTakeFirst();
  if (!member) throw new StaffError("Staf tidak ditemukan.");
  assertWithin(
    r,
    await rolePermissions(trx, member.role_id),
    "Staf ini punya izin yang tidak Anda punya. Minta pemilik untuk mengubahnya.",
  );
  const stores = await accessibleStoreIds(trx, actor.merchantId, member.id);
  if (r.stores && (!stores || [...stores].some((id) => !r.stores!.has(id))))
    throw new StaffError("Staf ini bekerja di toko yang tidak Anda pegang.");
  return { ...member, storeIds: stores ? [...stores].sort() : null };
}

/**
 * Clears another staff member's approval PIN, for when they forgot it or left a shift (#158). Needs
 * the same reach as changing their role: every permission they hold and every store they work at.
 * They set a new one themselves in Studio.
 */
export async function clearMemberPin(db: Kysely<DB>, actor: Actor, membershipId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    // Your own PIN is changed, never cleared: setting a new one needs no old PIN and ends a lock.
    if (membershipId === actor.membershipId) throw new StaffError("Ganti PIN Anda sendiri di halaman PIN persetujuan.");
    const r = await reach(trx, actor);
    const member = await lockMember(trx, actor, r, membershipId);
    await trx
      .updateTable("memberships")
      .set({ pin_hash: null, pin_set_at: null, pin_failed_count: 0, pin_locked_until: null })
      .where("id", "=", member.id)
      .execute();
    await audit(trx, actor, "memberships.pin", member.id, { set: true }, { set: false });
  });
}

export async function updateMember(
  db: Kysely<DB>,
  actor: Actor,
  membershipId: string,
  input: { roleId: string; storeIds: string[] | null; phone?: string },
): Promise<void> {
  // Empty clears the number; anything that is not a phone number is refused, not saved quietly.
  let phone: string | null | undefined;
  if (input.phone !== undefined) {
    const raw = input.phone.trim();
    phone = raw === "" ? null : normalizePhone(raw);
    if (phone === null && raw !== "") throw new StaffError("Nomor HP staf tidak valid. Contoh: 0812 3456 7890.");
  }
  await db.transaction().execute(async (trx) => {
    const r = await reach(trx, actor);
    const member = await lockMember(trx, actor, r, membershipId);
    const role = await lockRole(trx, actor, input.roleId);
    assertWithin(r, await rolePermissions(trx, role.id), "Anda tidak bisa memberi peran dengan izin yang tidak Anda punya.");
    const storeIds = await checkStores(trx, actor, r, input.storeIds);
    await trx
      .updateTable("memberships")
      .set(phone === undefined ? { role_id: role.id } : { role_id: role.id, phone })
      .where("id", "=", member.id)
      .execute();
    await replaceMemberStores(trx, actor.merchantId, member.id, storeIds);
    // A narrower role or fewer stores takes effect on the cashier at once.
    await trx
      .updateTable("counter_sessions")
      .set({ revoked_at: new Date() })
      .where("membership_id", "=", member.id)
      .where("revoked_at", "is", null)
      .execute();
    await audit(
      trx,
      actor,
      "memberships",
      member.id,
      { role_id: member.role_id, store_ids: member.storeIds },
      { role_id: role.id, store_ids: storeIds },
    );
  });
}

/** A reset link from a manager lives two hours: it is handed over in person or by chat, then used. */
export const STAFF_RESET_TTL_MS = 2 * 60 * 60 * 1000;

/**
 * A one-time link for a staff member to set a new password, made by a manager or owner in Studio (KSR-12,
 * ADR-110). It extends the platform mechanism (`password_reset_links`, redeemed at /admin/reset/<token>):
 * only the token's SHA-256 is stored, it works once, and using it signs the person out everywhere. Servana
 * sends no email; the manager gives the link to the person after checking who they are.
 *
 * Same reach as changing their role (`staff.manage`, every permission they hold, every store they work
 * at), never for yourself. A password belongs to one account for every merchant, so the account must work
 * only here and must not be a platform admin; anything else goes to a platform admin. A new link replaces
 * the open one; disabling the member revokes it. Asking is limited per manager.
 */
export async function createStaffPasswordResetLink(
  db: Kysely<DB>,
  actor: Actor,
  membershipId: string,
  now = new Date(),
): Promise<{ token: string; expiresAt: Date; email: string; fullName: string }> {
  if (!actor.membershipId) throw new StaffError("Akun Anda tidak punya izin untuk perubahan ini.");
  const issuerId = actor.membershipId;
  const tooMany = "Terlalu banyak link ganti password dalam satu jam. Coba lagi nanti.";
  if (!(await rateAvailable(db, "staff_reset_link", issuerId, undefined, now))) throw new StaffError(tooMany);
  const created = await db.transaction().execute(async (trx) => {
    const r = await reach(trx, actor);
    const member = await lockMember(trx, actor, r, membershipId);
    if (member.status !== "active") throw new StaffError("Link ganti password hanya untuk staf yang aktif.");
    const user = await trx
      .selectFrom("users")
      .select(["id", "email", "full_name", "is_platform_admin", "disabled_at"])
      .where("id", "=", member.user_id)
      .forUpdate()
      .executeTakeFirst();
    if (!user || user.disabled_at) throw new StaffError("Akun staf ini nonaktif.");
    if (user.is_platform_admin) throw new StaffError("Akun ini admin platform. Minta admin Servana.");
    const elsewhere = await trx
      .selectFrom("memberships")
      .select("id")
      .where("user_id", "=", user.id)
      .where("merchant_id", "<>", actor.merchantId)
      .where("is_platform_support", "=", false)
      .limit(1)
      .executeTakeFirst();
    if (elsewhere) throw new StaffError("Akun ini juga dipakai di merchant lain. Minta admin Servana.");
    const issuer = await trx.selectFrom("memberships").select("user_id").where("id", "=", issuerId).executeTakeFirstOrThrow();
    await trx
      .updateTable("password_reset_links")
      .set({ revoked_at: now })
      .where("user_id", "=", user.id)
      .where("used_at", "is", null)
      .where("revoked_at", "is", null)
      .execute();
    const token = newSessionToken();
    const expiresAt = new Date(now.getTime() + STAFF_RESET_TTL_MS);
    const link = await trx
      .insertInto("password_reset_links")
      .values({ user_id: user.id, token_hash: hashSessionToken(token), created_by: issuer.user_id, created_at: now, expires_at: expiresAt })
      .returning("id")
      .executeTakeFirstOrThrow();
    // The token itself is never written to the log.
    await audit(trx, actor, "password_reset_links", link.id, undefined, { membership_id: member.id, expires_at: expiresAt.toISOString() });
    return { token, expiresAt, email: user.email, fullName: user.full_name };
  });
  // Only a link that was made spends the budget; a refused request above does not.
  await consumeRate(db, "staff_reset_link", issuerId, undefined, now);
  return created;
}

/** Disabling ends the member's access to this merchant at once, in Studio and on every Counter device. */
export async function setMemberActive(
  db: Kysely<DB>,
  actor: Actor,
  membershipId: string,
  active: boolean,
  now = new Date(),
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const r = await reach(trx, actor);
    const member = await lockMember(trx, actor, r, membershipId);
    const status = active ? "active" : "disabled";
    if (member.status === status) return;
    if (active && member.status === "invited") throw new StaffError("Staf ini belum menerima undangan.");
    await trx.updateTable("memberships").set({ status }).where("id", "=", member.id).execute();
    if (!active) {
      await trx
        .updateTable("counter_sessions")
        .set({ revoked_at: now })
        .where("membership_id", "=", member.id)
        .where("revoked_at", "is", null)
        .execute();
      // A reset link made for this person stops with their access.
      await trx
        .updateTable("password_reset_links")
        .set({ revoked_at: now })
        .where("user_id", "=", member.user_id)
        .where("used_at", "is", null)
        .where("revoked_at", "is", null)
        .execute();
    }
    await audit(trx, actor, "memberships", member.id, { status: member.status }, { status });
  });
}

// ---------------------------------------------------------------- roles

export interface RoleInput {
  name: string;
  description: string | null;
  permissions: string[];
}

export function parseRoleInput(form: { name?: string; description?: string; permissions?: string[] }): RoleInput {
  const name = (form.name ?? "").trim().replace(/\s+/g, " ");
  if (!name || name.length > 40) throw new StaffError("Isi nama peran, paling panjang 40 karakter.");
  const description = (form.description ?? "").trim().replace(/\s+/g, " ") || null;
  if (description && description.length > 200) throw new StaffError("Keterangan paling panjang 200 karakter.");
  const permissions = [...new Set(form.permissions ?? [])].sort();
  if (!permissions.length) throw new StaffError("Pilih minimal satu izin.");
  return { name, description, permissions };
}

async function checkPermissionCodes(trx: Transaction<DB>, r: Reach, permissions: string[]) {
  const known = await trx.selectFrom("permissions").select("code").where("code", "in", permissions).execute();
  if (known.length !== permissions.length) throw new StaffError("Izin tidak dikenal.");
  assertWithin(r, permissions, "Anda tidak bisa memberi izin yang tidak Anda punya.");
}

function friendlyRoleError(error: unknown): never {
  const pg = error as { code?: string; constraint?: string };
  if (pg.code === "23505" && pg.constraint === "roles_merchant_id_name_key") throw new StaffError("Nama peran sudah dipakai.");
  throw error;
}

export async function createRole(db: Kysely<DB>, actor: Actor, input: RoleInput): Promise<string> {
  try {
    return await db.transaction().execute(async (trx) => {
      const r = await reach(trx, actor);
      if (await isLimitedToSomeStores(trx, actor.merchantId, r.stores)) throw new StaffError(ROLE_LIMITED_MESSAGE);
      await checkPermissionCodes(trx, r, input.permissions);
      const role = await trx
        .insertInto("roles")
        .values({ merchant_id: actor.merchantId, name: input.name, description: input.description })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("role_permissions")
        .values(input.permissions.map((code) => ({ role_id: role.id, permission_code: code })))
        .execute();
      await audit(trx, actor, "roles", role.id, undefined, input);
      return role.id;
    });
  } catch (error) {
    friendlyRoleError(error);
  }
}

export const ROLE_LIMITED_MESSAGE =
  "Peran berlaku untuk semua cabang, jadi hanya akun yang memegang semua cabang yang bisa mengubah, menambah, atau menghapusnya.";

/** Whether the stores a membership holds leave out a store of the merchant (rows that cover every store do not). */
export async function isLimitedToSomeStores(db: Kysely<DB> | Transaction<DB>, merchantId: string, stores: ReadonlySet<string> | null): Promise<boolean> {
  if (!stores) return false;
  const all = await db.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).where("deleted_at", "is", null).execute();
  return all.some((row) => !stores.has(row.id));
}

/** The Owner role is fixed, and nobody edits the role they hold themselves. A role applies in every store, so a store-limited actor cannot edit it. */
export async function updateRole(db: Kysely<DB>, actor: Actor, roleId: string, input: RoleInput): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      const r = await reach(trx, actor);
      if (await isLimitedToSomeStores(trx, actor.merchantId, r.stores)) throw new StaffError(ROLE_LIMITED_MESSAGE);
      const role = await lockRole(trx, actor, roleId);
      if (role.is_system) throw new StaffError("Peran Owner selalu punya semua izin dan tidak bisa diubah.");
      await assertNotOwnRole(trx, actor, role.id);
      const before = await rolePermissions(trx, role.id);
      assertWithin(r, before, "Peran ini punya izin yang tidak Anda punya. Minta pemilik untuk mengubahnya.");
      await checkPermissionCodes(trx, r, input.permissions);
      await trx.updateTable("roles").set({ name: input.name, description: input.description }).where("id", "=", role.id).execute();
      await trx.deleteFrom("role_permissions").where("role_id", "=", role.id).execute();
      await trx
        .insertInto("role_permissions")
        .values(input.permissions.map((code) => ({ role_id: role.id, permission_code: code })))
        .execute();
      // Cashiers holding this role sign in again with the new permissions.
      await trx
        .updateTable("counter_sessions")
        .set({ revoked_at: new Date() })
        .where("revoked_at", "is", null)
        .where("membership_id", "in", (eb) => eb.selectFrom("memberships").select("id").where("role_id", "=", role.id))
        .execute();
      await audit(trx, actor, "roles", role.id, { name: role.name, description: role.description, permissions: before }, input);
    });
  } catch (error) {
    friendlyRoleError(error);
  }
}

async function assertNotOwnRole(trx: Transaction<DB>, actor: Actor, roleId: string) {
  if (!actor.membershipId) return;
  const own = await trx.selectFrom("memberships").select("role_id").where("id", "=", actor.membershipId).executeTakeFirst();
  if (own?.role_id === roleId) throw new StaffError("Anda tidak bisa mengubah peran yang Anda pegang sendiri.");
}

/** Deletes a role nobody holds and no open invite uses. */
export async function deleteRole(db: Kysely<DB>, actor: Actor, roleId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const r = await reach(trx, actor);
    if (await isLimitedToSomeStores(trx, actor.merchantId, r.stores)) throw new StaffError(ROLE_LIMITED_MESSAGE);
    const role = await lockRole(trx, actor, roleId);
    if (role.is_system) throw new StaffError("Peran Owner tidak bisa dihapus.");
    const before = await rolePermissions(trx, role.id);
    assertWithin(r, before, "Peran ini punya izin yang tidak Anda punya. Minta pemilik untuk menghapusnya.");
    const used = await trx.selectFrom("memberships").select("id").where("role_id", "=", role.id).limit(1).executeTakeFirst();
    if (used) throw new StaffError("Masih ada staf dengan peran ini. Pindahkan mereka ke peran lain dulu.");
    const invited = await trx
      .selectFrom("staff_invites")
      .select("id")
      .where("role_id", "=", role.id)
      .where("accepted_at", "is", null)
      .where("revoked_at", "is", null)
      .limit(1)
      .executeTakeFirst();
    if (invited) throw new StaffError("Masih ada undangan dengan peran ini. Batalkan undangannya dulu.");
    // Closed invites keep their history; they point at the role, so the role stays unless none do.
    const history = await trx.selectFrom("staff_invites").select("id").where("role_id", "=", role.id).limit(1).executeTakeFirst();
    if (history) throw new StaffError("Peran ini pernah dipakai di undangan. Ubah namanya jika tidak dipakai lagi.");
    await trx.deleteFrom("roles").where("id", "=", role.id).execute();
    await audit(trx, actor, "roles", role.id, { name: role.name, permissions: before }, null);
  });
}
