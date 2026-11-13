import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { getDummyHash, verifyPassword } from "./password";
import {
  LOCKOUT_MAX_FAILURES,
  LOCKOUT_WINDOW_MS,
  SESSION_TOUCH_INTERVAL_MS,
  SESSION_TTL_MS,
  isFinancePermission,
  isLockedOut,
  normalizeEmail,
} from "./policy";
import { hasPlatformPermission } from "./platform-roles";
import { hashSessionToken, newSessionToken } from "./tokens";

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

export type AuthenticateResult =
  | { ok: true; userId: string }
  | { ok: false; reason: "invalid" | "locked" };

export interface SessionUser {
  sessionId: string;
  userId: string;
  email: string;
  fullName: string;
  isPlatformAdmin: boolean;
  /** Stored platform role of a platform admin (ADR-114); null for staff and for admins made before roles. Read it with `effectivePlatformRole`. */
  platformRole?: string | null;
}

export async function authenticate(
  db: Kysely<DB>,
  rawEmail: string,
  password: string,
  meta: RequestMeta,
  now = new Date(),
): Promise<AuthenticateResult> {
  const email = normalizeEmail(rawEmail);

  // The lockout counts per (email, IP): a stranger who knows the owner's email cannot lock the owner out
  // from another network. Without an IP, only attempts that also had no IP count.
  const recent = await db
    .selectFrom("login_attempts")
    .select(["succeeded", "attempted_at"])
    .where("email", "=", email)
    .where((eb) => (meta.ip === null ? eb("ip", "is", null) : eb("ip", "=", meta.ip)))
    .where("attempted_at", ">", new Date(now.getTime() - LOCKOUT_WINDOW_MS))
    .orderBy("attempted_at", "desc")
    .limit(LOCKOUT_MAX_FAILURES)
    .execute();
  if (isLockedOut(recent.map((row) => ({ succeeded: row.succeeded, attemptedAt: row.attempted_at })), now)) {
    return { ok: false, reason: "locked" };
  }

  const user = await db
    .selectFrom("users")
    .select(["id", "password_hash", "disabled_at"])
    .where("email", "=", email)
    .executeTakeFirst();

  // Always run one scrypt verification so response time does not reveal whether the email exists.
  const passwordOk = await verifyPassword(password, user?.password_hash ?? (await getDummyHash()));
  const succeeded = Boolean(user && user.password_hash && !user.disabled_at && passwordOk);

  await db
    .insertInto("login_attempts")
    .values({ email, ip: meta.ip, succeeded, attempted_at: now })
    .execute();

  return succeeded && user ? { ok: true, userId: user.id } : { ok: false, reason: "invalid" };
}

export async function createSession(
  db: Kysely<DB>,
  userId: string,
  meta: RequestMeta,
  now = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const token = newSessionToken();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await db
    .insertInto("user_sessions")
    .values({
      user_id: userId,
      token_hash: hashSessionToken(token),
      created_at: now,
      last_seen_at: now,
      expires_at: expiresAt,
      ip: meta.ip,
      user_agent: meta.userAgent?.slice(0, 500) ?? null,
    })
    .execute();
  return { token, expiresAt };
}

/** Resolves a cookie token to its user, or null when the session is unknown, expired, revoked or the user is disabled. */
export async function getSessionUser(db: Kysely<DB>, token: string, now = new Date()): Promise<SessionUser | null> {
  const row = await db
    .selectFrom("user_sessions as s")
    .innerJoin("users as u", "u.id", "s.user_id")
    .select([
      "s.id as sessionId",
      "s.last_seen_at",
      "u.id as userId",
      "u.email",
      "u.full_name",
      "u.is_platform_admin",
      "u.platform_role",
    ])
    .where("s.token_hash", "=", hashSessionToken(token))
    .where("s.revoked_at", "is", null)
    .where("s.expires_at", ">", now)
    .where("u.disabled_at", "is", null)
    .executeTakeFirst();
  if (!row) return null;

  if (now.getTime() - row.last_seen_at.getTime() > SESSION_TOUCH_INTERVAL_MS) {
    await db.updateTable("user_sessions").set({ last_seen_at: now }).where("id", "=", row.sessionId).execute();
  }

  return {
    sessionId: row.sessionId,
    userId: row.userId,
    email: row.email,
    fullName: row.full_name,
    isPlatformAdmin: row.is_platform_admin,
    platformRole: row.platform_role,
  };
}

export async function revokeSession(db: Kysely<DB>, token: string, now = new Date()): Promise<void> {
  await db
    .updateTable("user_sessions")
    .set({ revoked_at: now })
    .where("token_hash", "=", hashSessionToken(token))
    .where("revoked_at", "is", null)
    .execute();
}

export interface MerchantAccess {
  merchantId: string;
  merchantName: string;
  merchantSlug: string;
  merchantStatus: "active" | "suspended" | "closed";
  /**
   * The membership changes are made through, used as `changed_by` in the audit log. A platform admin
   * works through their own active membership there, or else a support membership made when they first
   * open the merchant (ADR-033); null until then.
   */
  membershipId: string | null;
  roleName: string | null;
  permissions: ReadonlySet<string>;
  /** True when the access comes from `users.is_platform_admin`, not from a staff role. */
  viaPlatform: boolean;
}

/**
 * Merchants the user may manage. Staff lose access while their merchant is suspended or closed; a
 * platform admin sees every merchant that is not deleted, with every permission, so it can be restored.
 */
export async function listMerchantAccess(db: Kysely<DB>, user: SessionUser): Promise<MerchantAccess[]> {
  // Opening a merchant is the support shortcut; a role without it (finance) works through its own staff memberships only.
  if (user.isPlatformAdmin && hasPlatformPermission(user.platformRole, "platform.support.enter")) {
    const [merchants, permissions] = await Promise.all([
      db
        .selectFrom("merchants as m")
        .leftJoin("memberships as ms", (join) =>
          join.onRef("ms.merchant_id", "=", "m.id").on("ms.user_id", "=", user.userId).on("ms.status", "=", "active"),
        )
        .select(["m.id", "m.name", "m.slug", "m.status", "ms.id as membershipId"])
        .where("m.deleted_at", "is", null)
        .orderBy("m.name")
        .execute(),
      db.selectFrom("permissions").select("code").execute(),
    ]);
    const all = new Set(permissions.map((row) => row.code).filter((code) => !isFinancePermission(code)));
    return merchants.map((m) => ({
      merchantId: m.id,
      merchantName: m.name,
      merchantSlug: m.slug,
      merchantStatus: m.status as MerchantAccess["merchantStatus"],
      membershipId: m.membershipId,
      roleName: null,
      permissions: all,
      viaPlatform: true,
    }));
  }

  const rows = await db
    .selectFrom("memberships as ms")
    .innerJoin("merchants as m", "m.id", "ms.merchant_id")
    .innerJoin("roles as r", "r.id", "ms.role_id")
    .leftJoin("role_permissions as rp", "rp.role_id", "r.id")
    .select(["m.id", "m.name", "m.slug", "ms.id as membershipId", "r.name as roleName", "rp.permission_code"])
    .where("ms.user_id", "=", user.userId)
    .where("ms.status", "=", "active")
    // A support membership only works while its user is a platform admin (ADR-033).
    .where("ms.is_platform_support", "=", false)
    .where("m.status", "=", "active")
    .where("m.deleted_at", "is", null)
    .orderBy("m.name")
    .execute();

  const byMerchant = new Map<string, MerchantAccess & { permissions: Set<string> }>();
  for (const row of rows) {
    let access = byMerchant.get(row.id);
    if (!access) {
      access = {
        merchantId: row.id,
        merchantName: row.name,
        merchantSlug: row.slug,
        merchantStatus: "active",
        membershipId: row.membershipId,
        roleName: row.roleName,
        permissions: new Set(),
        viaPlatform: false,
      };
      byMerchant.set(row.id, access);
    }
    if (row.permission_code) access.permissions.add(row.permission_code);
  }
  return [...byMerchant.values()];
}
