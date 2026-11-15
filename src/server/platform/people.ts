import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { hashPassword, passwordProblem } from "@/server/auth/password";
import { PLATFORM_ROLES, effectivePlatformRole, type PlatformRole } from "@/server/auth/platform-roles";
import { normalizeEmail } from "@/server/auth/policy";
import { hashSessionToken, newSessionToken } from "@/server/auth/tokens";
import { isUuid } from "@/server/menu/validation";
import { platformAudit } from "./audit";
import { PlatformError } from "./merchants";
import { disableSupportMemberships } from "./support";

/*
 * People across the platform (ADR-033): platform admins and their invite links, and support for any
 * staff user — disable, sign out everywhere, or a one-time link to set a new password. Callers have
 * checked `requirePlatformAdmin`; `adminId` is that admin.
 */

export const PLATFORM_INVITE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
export const PASSWORD_RESET_TTL_MS = 24 * 60 * 60 * 1000;
/** A link the person asks for themselves ("Lupa password"): short, because it travels by email. */
export const SELF_RESET_TTL_MS = 60 * 60 * 1000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN = /^[A-Za-z0-9_-]{20,100}$/;

type Db = Kysely<DB> | Transaction<DB>;

// ---------------------------------------------------------------- platform admins

export interface PlatformAdmin {
  userId: string;
  fullName: string;
  email: string;
  role: PlatformRole;
  disabled: boolean;
  lastSeenAt: Date | null;
}

export interface PlatformAdminInvite {
  id: string;
  email: string;
  fullName: string | null;
  role: PlatformRole;
  invitedBy: string;
  expiresAt: Date;
  expired: boolean;
}

export async function listPlatformAdmins(db: Db, now = new Date()): Promise<{ admins: PlatformAdmin[]; invites: PlatformAdminInvite[] }> {
  const [admins, invites] = await Promise.all([
    db
      .selectFrom("users as u")
      .select((eb) => [
        "u.id",
        "u.full_name",
        "u.email",
        "u.platform_role",
        "u.disabled_at",
        eb.selectFrom("user_sessions as s").select((e) => e.fn.max("s.last_seen_at").as("n")).whereRef("s.user_id", "=", "u.id").as("last_seen_at"),
      ])
      .where("u.is_platform_admin", "=", true)
      .orderBy("u.full_name")
      .execute(),
    db
      .selectFrom("platform_admin_invites as i")
      .innerJoin("users as u", "u.id", "i.invited_by")
      .select(["i.id", "i.email", "i.full_name", "i.platform_role", "i.expires_at", "u.full_name as invited_by"])
      .where("i.accepted_at", "is", null)
      .where("i.revoked_at", "is", null)
      .orderBy("i.created_at", "desc")
      .execute(),
  ]);
  return {
    admins: admins.map((a) => ({
      userId: a.id,
      fullName: a.full_name,
      email: a.email,
      role: effectivePlatformRole(a.platform_role),
      disabled: Boolean(a.disabled_at),
      lastSeenAt: a.last_seen_at ? new Date(a.last_seen_at as string | Date) : null,
    })),
    invites: invites.map((i) => ({
      id: i.id,
      email: i.email,
      fullName: i.full_name,
      role: effectivePlatformRole(i.platform_role),
      invitedBy: i.invited_by,
      expiresAt: new Date(i.expires_at),
      expired: new Date(i.expires_at) <= now,
    })),
  };
}

export function parsePlatformRole(value: unknown): PlatformRole {
  if (typeof value === "string" && (PLATFORM_ROLES as readonly string[]).includes(value)) return value as PlatformRole;
  throw new PlatformError("Pilih peran: owner, admin, keuangan, atau dukungan.");
}

export function parsePlatformInvite(form: { email?: string; fullName?: string; role?: string }): { email: string; fullName: string | null; role: PlatformRole } {
  const email = normalizeEmail(form.email ?? "");
  if (!email || email.length > 320 || !EMAIL.test(email)) throw new PlatformError("Format email belum benar.");
  const fullName = (form.fullName ?? "").trim().replace(/\s+/g, " ") || null;
  if (fullName && fullName.length > 120) throw new PlatformError("Nama paling panjang 120 karakter.");
  return { email, fullName, role: parsePlatformRole(form.role ?? "admin") };
}

/**
 * Turns a clash on one of the "one open link" unique indexes, from two submits at the same moment, into
 * a message instead of an error page.
 */
function rethrowOpenClash(constraint: string, message: string) {
  return (error: unknown): never => {
    const pg = error as { code?: string; constraint?: string };
    if (pg.code === "23505" && pg.constraint === constraint) throw new PlatformError(message);
    throw error;
  };
}

/** A link that makes its receiver a platform admin. Shown once; a new link for the same email replaces the old one. */
export async function invitePlatformAdmin(
  db: Kysely<DB>,
  adminId: string,
  input: { email: string; fullName: string | null; role: PlatformRole },
  now = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  return db.transaction().execute(async (trx) => {
    const user = await trx.selectFrom("users").select(["id", "is_platform_admin"]).where("email", "=", input.email).executeTakeFirst();
    if (user?.is_platform_admin) throw new PlatformError(`${input.email} sudah menjadi admin platform.`);
    await trx
      .updateTable("platform_admin_invites")
      .set({ revoked_at: now })
      .where("email", "=", input.email)
      .where("accepted_at", "is", null)
      .where("revoked_at", "is", null)
      .execute();
    const token = newSessionToken();
    const expiresAt = new Date(now.getTime() + PLATFORM_INVITE_TTL_MS);
    const invite = await trx
      .insertInto("platform_admin_invites")
      .values({
        email: input.email,
        full_name: input.fullName,
        platform_role: input.role,
        token_hash: hashSessionToken(token),
        invited_by: adminId,
        created_at: now,
        expires_at: expiresAt,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await platformAudit(trx, adminId, { action: "platform_admin_invited", targetUserId: user?.id ?? null, detail: { email: input.email, role: input.role, invite_id: invite.id } }, now);
    return { token, expiresAt };
  }).catch(rethrowOpenClash("platform_admin_invites_open_email", "Undangan untuk email ini baru saja dibuat. Coba lagi untuk membuat link baru."));
}

export async function revokePlatformAdminInvite(db: Kysely<DB>, adminId: string, inviteId: string, now = new Date()): Promise<void> {
  if (!isUuid(inviteId)) throw new PlatformError("Undangan tidak ditemukan.");
  await db.transaction().execute(async (trx) => {
    const revoked = await trx
      .updateTable("platform_admin_invites")
      .set({ revoked_at: now })
      .where("id", "=", inviteId)
      .where("accepted_at", "is", null)
      .where("revoked_at", "is", null)
      .returning("email")
      .executeTakeFirst();
    if (!revoked) throw new PlatformError("Undangan tidak ditemukan atau sudah dipakai.");
    await platformAudit(trx, adminId, { action: "platform_admin_invite_revoked", detail: { email: revoked.email, invite_id: inviteId } }, now);
  });
}

export type PlatformInviteView =
  | { state: "open"; email: string; fullName: string | null; invitedBy: string; hasAccount: boolean; expiresAt: Date }
  | { state: "expired" | "used" | "unknown" };

export async function readPlatformAdminInvite(db: Db, token: string, now = new Date()): Promise<PlatformInviteView> {
  if (!TOKEN.test(token)) return { state: "unknown" };
  const invite = await db
    .selectFrom("platform_admin_invites as i")
    .innerJoin("users as u", "u.id", "i.invited_by")
    .select(["i.email", "i.full_name", "i.expires_at", "i.accepted_at", "i.revoked_at", "u.full_name as invited_by"])
    .where("i.token_hash", "=", hashSessionToken(token))
    .executeTakeFirst();
  if (!invite) return { state: "unknown" };
  if (invite.accepted_at || invite.revoked_at) return { state: "used" };
  if (new Date(invite.expires_at) <= now) return { state: "expired" };
  const user = await db.selectFrom("users").select("id").where("email", "=", invite.email).executeTakeFirst();
  return {
    state: "open",
    email: invite.email,
    fullName: invite.full_name,
    invitedBy: invite.invited_by,
    hasAccount: Boolean(user),
    expiresAt: new Date(invite.expires_at),
  };
}

/**
 * Accepts a platform admin invite: a new person sets their name and password, someone with an account
 * accepts while signed in with the invited email. Returns the user to sign in.
 */
export async function acceptPlatformAdminInvite(
  db: Kysely<DB>,
  token: string,
  input: { userId: string } | { fullName: string; password: string },
  now = new Date(),
): Promise<{ userId: string }> {
  let passwordHash: string | null = null;
  let fullName: string | null = null;
  if (!("userId" in input)) {
    fullName = input.fullName.trim().replace(/\s+/g, " ");
    if (!fullName || fullName.length > 120) throw new PlatformError("Isi nama Anda, paling panjang 120 karakter.");
    const problem = passwordProblem(input.password);
    if (problem) throw new PlatformError(problem);
    passwordHash = await hashPassword(input.password);
  }
  if (!TOKEN.test(token)) throw new PlatformError("Link undangan tidak berlaku.");
  return db.transaction().execute(async (trx) => {
    const invite = await trx
      .selectFrom("platform_admin_invites")
      .select(["id", "email", "invited_by", "platform_role", "expires_at", "accepted_at", "revoked_at"])
      .where("token_hash", "=", hashSessionToken(token))
      .forUpdate()
      .executeTakeFirst();
    if (!invite || invite.accepted_at || invite.revoked_at) throw new PlatformError("Link undangan tidak berlaku.");
    if (new Date(invite.expires_at) <= now) throw new PlatformError("Link undangan sudah kedaluwarsa. Minta link baru ke admin platform.");
    // The admin who made the link must still be one when it is used.
    const inviter = await trx
      .selectFrom("users")
      .select("id")
      .where("id", "=", invite.invited_by)
      .where("is_platform_admin", "=", true)
      .where("disabled_at", "is", null)
      .executeTakeFirst();
    if (!inviter) throw new PlatformError("Link undangan tidak berlaku.");

    let userId: string;
    if ("userId" in input) {
      const user = await trx.selectFrom("users").select(["id", "email", "disabled_at"]).where("id", "=", input.userId).executeTakeFirst();
      if (!user || user.disabled_at) throw new PlatformError("Akun tidak ditemukan.");
      if (user.email !== invite.email) throw new PlatformError(`Undangan ini untuk ${invite.email}. Keluar lalu masuk dengan email itu.`);
      userId = user.id;
      await trx.updateTable("users").set({ is_platform_admin: true, platform_role: invite.platform_role, updated_at: now }).where("id", "=", userId).execute();
    } else {
      const existing = await trx.selectFrom("users").select("id").where("email", "=", invite.email).executeTakeFirst();
      if (existing) throw new PlatformError("Email ini sudah punya akun Servana. Masuk dulu untuk menerima undangan.");
      const user = await trx
        .insertInto("users")
        .values({ email: invite.email, full_name: fullName!, password_hash: passwordHash, password_changed_at: now, is_platform_admin: true, platform_role: invite.platform_role })
        .returning("id")
        .executeTakeFirstOrThrow();
      userId = user.id;
    }
    await trx.updateTable("platform_admin_invites").set({ accepted_at: now, accepted_by: userId }).where("id", "=", invite.id).execute();
    await platformAudit(trx, userId, { action: "platform_admin_granted", targetUserId: userId, detail: { invite_id: invite.id, invited_by: invite.invited_by, role: invite.platform_role } }, now);
    return { userId };
  });
}

/**
 * Changes a platform admin's role. Never your own, and the last active owner cannot be demoted, so the
 * platform always has someone who can approve rates and change roles.
 */
export async function setPlatformRole(db: Kysely<DB>, adminId: string, userId: string, role: PlatformRole, now = new Date()): Promise<void> {
  if (!isUuid(userId)) throw new PlatformError("Akun tidak ditemukan.");
  if (userId === adminId) throw new PlatformError("Anda tidak bisa mengubah peran Anda sendiri. Minta owner lain.");
  await db.transaction().execute(async (trx) => {
    const admins = await trx
      .selectFrom("users")
      .select(["id", "disabled_at", "platform_role"])
      .where("is_platform_admin", "=", true)
      .orderBy("id")
      .forUpdate()
      .execute();
    const target = admins.find((a) => a.id === userId);
    if (!target) throw new PlatformError("Akun ini bukan admin platform.");
    const before = effectivePlatformRole(target.platform_role);
    if (before === role) return;
    if (before === "owner" && !admins.some((a) => a.id !== userId && !a.disabled_at && a.platform_role === "owner")) {
      throw new PlatformError("Harus ada minimal satu owner aktif. Jadikan admin lain owner dulu.");
    }
    await trx.updateTable("users").set({ platform_role: role, updated_at: now }).where("id", "=", userId).execute();
    await platformAudit(trx, adminId, { action: "platform_role_changed", targetUserId: userId, detail: { from: before, to: role } }, now);
  });
}

/**
 * Takes platform admin away from someone. Nobody removes themselves, and the last active platform admin
 * stays, so the platform can never be left without one. Their support access ends at once.
 */
export async function revokePlatformAdmin(db: Kysely<DB>, adminId: string, userId: string, now = new Date()): Promise<void> {
  if (!isUuid(userId)) throw new PlatformError("Akun tidak ditemukan.");
  if (userId === adminId) throw new PlatformError("Anda tidak bisa mencabut akses admin Anda sendiri. Minta admin platform lain.");
  await db.transaction().execute(async (trx) => {
    // Lock every admin row so two admins removing each other cannot both succeed.
    const admins = await trx
      .selectFrom("users")
      .select(["id", "disabled_at", "platform_role"])
      .where("is_platform_admin", "=", true)
      .orderBy("id")
      .forUpdate()
      .execute();
    const target = admins.find((a) => a.id === userId);
    if (!target) throw new PlatformError("Akun ini bukan admin platform.");
    const remaining = admins.filter((a) => a.id !== userId && !a.disabled_at);
    if (!remaining.length) throw new PlatformError("Harus ada minimal satu admin platform aktif.");
    if (target.platform_role === "owner" && !remaining.some((a) => a.platform_role === "owner")) {
      throw new PlatformError("Harus ada minimal satu owner aktif. Jadikan admin lain owner dulu.");
    }
    await trx.updateTable("users").set({ is_platform_admin: false, platform_role: null, updated_at: now }).where("id", "=", userId).execute();
    await disableSupportMemberships(trx, userId, now);
    await platformAudit(trx, adminId, { action: "platform_admin_revoked", targetUserId: userId }, now);
  });
}

// ---------------------------------------------------------------- staff users

interface PlatformUserMembership {
  merchantName: string;
  merchantSlug: string;
  merchantStatus: string;
  roleName: string;
  status: string;
}

export interface PlatformUser {
  userId: string;
  fullName: string;
  email: string;
  isPlatformAdmin: boolean;
  disabled: boolean;
  lastSeenAt: Date | null;
  activeSessions: number;
  memberships: PlatformUserMembership[];
}

export const USER_SEARCH_LIMIT = 30;

/** Staff users whose email or name contains `q` (at least two characters), with the merchants they work at. */
export async function searchUsers(db: Db, rawQuery: string, now = new Date()): Promise<PlatformUser[]> {
  const q = rawQuery.trim().toLowerCase();
  if (q.length < 2) return [];
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const users = await db
    .selectFrom("users as u")
    .select((eb) => [
      "u.id",
      "u.full_name",
      "u.email",
      "u.is_platform_admin",
      "u.disabled_at",
      eb.selectFrom("user_sessions as s").select((e) => e.fn.max("s.last_seen_at").as("n")).whereRef("s.user_id", "=", "u.id").as("last_seen_at"),
      eb
        .selectFrom("user_sessions as s")
        .select((e) => e.fn.countAll<string>().as("n"))
        .whereRef("s.user_id", "=", "u.id")
        .where("s.revoked_at", "is", null)
        .where("s.expires_at", ">", now)
        .as("active_sessions"),
    ])
    .where((eb) => eb.or([eb("u.email", "like", like), eb(eb.fn("lower", ["u.full_name"]), "like", like)]))
    .orderBy(sql`position(${q} in u.email)`)
    .orderBy("u.email")
    .limit(USER_SEARCH_LIMIT)
    .execute();
  if (!users.length) return [];
  const memberships = await db
    .selectFrom("memberships as ms")
    .innerJoin("merchants as m", "m.id", "ms.merchant_id")
    .innerJoin("roles as r", "r.id", "ms.role_id")
    .select(["ms.user_id", "m.name", "m.slug", "m.status as merchant_status", "r.name as role_name", "ms.status"])
    .where(
      "ms.user_id",
      "in",
      users.map((u) => u.id),
    )
    .where("ms.is_platform_support", "=", false)
    .where("m.deleted_at", "is", null)
    .orderBy("m.name")
    .execute();
  return users.map((u) => ({
    userId: u.id,
    fullName: u.full_name,
    email: u.email,
    isPlatformAdmin: u.is_platform_admin,
    disabled: Boolean(u.disabled_at),
    lastSeenAt: u.last_seen_at ? new Date(u.last_seen_at as string | Date) : null,
    activeSessions: Number(u.active_sessions ?? 0),
    memberships: memberships
      .filter((m) => m.user_id === u.id)
      .map((m) => ({ merchantName: m.name, merchantSlug: m.slug, merchantStatus: m.merchant_status, roleName: m.role_name, status: m.status })),
  }));
}

/** `guardAdmin: false` only when disabling, where setUserDisabled has its own, clearer refusal for a platform admin's account. */
async function lockUser(trx: Transaction<DB>, adminId: string, userId: string, guardAdmin = true) {
  if (!isUuid(userId)) throw new PlatformError("Akun tidak ditemukan.");
  if (userId === adminId) throw new PlatformError("Untuk akun Anda sendiri, pakai menu akun biasa.");
  const user = await trx
    .selectFrom("users")
    .select(["id", "email", "is_platform_admin", "disabled_at"])
    .where("id", "=", userId)
    .forUpdate()
    .executeTakeFirst();
  if (!user) throw new PlatformError("Akun tidak ditemukan.");
  // A role below owner never reaches a platform admin's account: a reset link there would let support sign in as the owner (ADR-114).
  if (guardAdmin && user.is_platform_admin) {
    const actor = await trx.selectFrom("users").select("platform_role").where("id", "=", adminId).executeTakeFirst();
    if (effectivePlatformRole(actor?.platform_role) !== "owner") throw new PlatformError("Hanya owner yang bisa mengubah akses akun admin platform.");
  }
  return user;
}

async function signOutEverywhere(trx: Transaction<DB>, userId: string, now: Date): Promise<number> {
  const studio = await trx
    .updateTable("user_sessions")
    .set({ revoked_at: now })
    .where("user_id", "=", userId)
    .where("revoked_at", "is", null)
    .returning("id")
    .execute();
  const counter = await trx
    .updateTable("counter_sessions")
    .set({ revoked_at: now })
    .where("revoked_at", "is", null)
    .where("membership_id", "in", (eb) => eb.selectFrom("memberships").select("id").where("user_id", "=", userId))
    .returning("id")
    .execute();
  return studio.length + counter.length;
}

/**
 * Stops or restores one person's sign-in on every merchant, in Studio and Counter. A platform admin is
 * not disabled here: remove their platform access first.
 */
export async function setUserDisabled(db: Kysely<DB>, adminId: string, userId: string, disabled: boolean, now = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const user = await lockUser(trx, adminId, userId, !disabled);
    if (Boolean(user.disabled_at) === disabled) return;
    if (disabled && user.is_platform_admin) throw new PlatformError("Cabut dulu akses admin platform akun ini, lalu nonaktifkan.");
    await trx.updateTable("users").set({ disabled_at: disabled ? now : null, updated_at: now }).where("id", "=", userId).execute();
    if (disabled) {
      await signOutEverywhere(trx, userId, now);
      await trx.updateTable("password_reset_links").set({ revoked_at: now }).where("user_id", "=", userId).where("used_at", "is", null).where("revoked_at", "is", null).execute();
    }
    await platformAudit(trx, adminId, { action: disabled ? "user_disabled" : "user_enabled", targetUserId: userId }, now);
  });
}

/** Signs someone out of every Studio browser and Counter device, for a lost phone or a shared password. */
export async function revokeUserSessions(db: Kysely<DB>, adminId: string, userId: string, now = new Date()): Promise<number> {
  return db.transaction().execute(async (trx) => {
    await lockUser(trx, adminId, userId);
    const ended = await signOutEverywhere(trx, userId, now);
    await platformAudit(trx, adminId, { action: "user_sessions_revoked", targetUserId: userId, detail: { sessions: ended } }, now);
    return ended;
  });
}

/**
 * A one-time link, valid for a day, for someone who forgot their password. Servana sends no email, so the
 * admin gives it to the person after checking who they are. A new link replaces the open one.
 */
export async function createPasswordResetLink(
  db: Kysely<DB>,
  adminId: string,
  userId: string,
  now = new Date(),
): Promise<{ token: string; expiresAt: Date; email: string }> {
  return db.transaction().execute(async (trx) => {
    const user = await lockUser(trx, adminId, userId);
    if (user.disabled_at) throw new PlatformError("Akun ini nonaktif. Aktifkan dulu sebelum membuat link ganti password.");
    await trx
      .updateTable("password_reset_links")
      .set({ revoked_at: now })
      .where("user_id", "=", userId)
      .where("used_at", "is", null)
      .where("revoked_at", "is", null)
      .execute();
    const token = newSessionToken();
    const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS);
    await trx
      .insertInto("password_reset_links")
      .values({ user_id: userId, token_hash: hashSessionToken(token), created_by: adminId, created_at: now, expires_at: expiresAt })
      .execute();
    await platformAudit(trx, adminId, { action: "password_reset_link_created", targetUserId: userId }, now);
    return { token, expiresAt, email: user.email };
  }).catch(rethrowOpenClash("password_reset_links_open", "Link ganti password untuk akun ini baru saja dibuat. Coba lagi."));
}

/**
 * "Lupa password": a one-hour link for the account behind an address, made without a signed-in person.
 * Null when no active account has the address; the caller must answer the same either way. One open link
 * per account, so a new request stops the one before it. Works for every role, Studio staff and platform
 * admins alike: the link goes only to the address on the account.
 */
export async function requestSelfPasswordReset(
  db: Kysely<DB>,
  rawEmail: string,
  now = new Date(),
): Promise<{ token: string; expiresAt: Date; email: string; fullName: string; userId: string } | null> {
  const email = normalizeEmail(rawEmail);
  return db.transaction().execute(async (trx) => {
    const user = await trx
      .selectFrom("users")
      .select(["id", "email", "full_name", "disabled_at"])
      .where("email", "=", email)
      .forUpdate()
      .executeTakeFirst();
    if (!user || user.disabled_at) return null;
    await trx
      .updateTable("password_reset_links")
      .set({ revoked_at: now })
      .where("user_id", "=", user.id)
      .where("used_at", "is", null)
      .where("revoked_at", "is", null)
      .execute();
    const token = newSessionToken();
    const expiresAt = new Date(now.getTime() + SELF_RESET_TTL_MS);
    await trx
      .insertInto("password_reset_links")
      .values({ user_id: user.id, token_hash: hashSessionToken(token), created_by: user.id, created_at: now, expires_at: expiresAt })
      .execute();
    await platformAudit(trx, user.id, { action: "password_reset_requested", targetUserId: user.id }, now);
    return { token, expiresAt, email: user.email, fullName: user.full_name, userId: user.id };
  });
}

export type PasswordResetView = { state: "open"; email: string; fullName: string } | { state: "expired" | "used" | "unknown" };

export async function readPasswordReset(db: Db, token: string, now = new Date()): Promise<PasswordResetView> {
  if (!TOKEN.test(token)) return { state: "unknown" };
  const link = await db
    .selectFrom("password_reset_links as l")
    .innerJoin("users as u", "u.id", "l.user_id")
    .select(["l.expires_at", "l.used_at", "l.revoked_at", "u.email", "u.full_name", "u.disabled_at"])
    .where("l.token_hash", "=", hashSessionToken(token))
    .executeTakeFirst();
  if (!link || link.disabled_at) return { state: "unknown" };
  if (link.used_at || link.revoked_at) return { state: "used" };
  if (new Date(link.expires_at) <= now) return { state: "expired" };
  return { state: "open", email: link.email, fullName: link.full_name };
}

/** Sets the new password from a reset link, then signs the person out everywhere. Returns who to sign in. */
export async function redeemPasswordReset(db: Kysely<DB>, token: string, password: string, now = new Date()): Promise<{ userId: string }> {
  const problem = passwordProblem(password);
  if (problem) throw new PlatformError(problem);
  if (!TOKEN.test(token)) throw new PlatformError("Link ganti password tidak berlaku.");
  const passwordHash = await hashPassword(password);
  return db.transaction().execute(async (trx) => {
    const link = await trx
      .selectFrom("password_reset_links as l")
      .innerJoin("users as u", "u.id", "l.user_id")
      .select(["l.id", "l.user_id", "l.expires_at", "l.used_at", "l.revoked_at", "u.disabled_at"])
      .where("l.token_hash", "=", hashSessionToken(token))
      .forUpdate(["l"])
      .executeTakeFirst();
    if (!link || link.used_at || link.revoked_at || link.disabled_at) throw new PlatformError("Link ganti password tidak berlaku.");
    if (new Date(link.expires_at) <= now) throw new PlatformError("Link ganti password sudah kedaluwarsa. Minta link baru ke manajer atau admin Servana.");
    await trx
      .updateTable("users")
      .set({ password_hash: passwordHash, password_changed_at: now, updated_at: now })
      .where("id", "=", link.user_id)
      .execute();
    await trx.updateTable("password_reset_links").set({ used_at: now }).where("id", "=", link.id).execute();
    await signOutEverywhere(trx, link.user_id, now);
    await platformAudit(trx, link.user_id, { action: "password_reset_used", targetUserId: link.user_id }, now);
    return { userId: link.user_id };
  });
}
