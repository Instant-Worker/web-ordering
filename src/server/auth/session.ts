import "server-only";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { REQUEST_PATH_HEADER } from "@/lib/auth/platform-path";
import { getDb } from "@/server/db/client";
import { safeNext } from "./next";
import { hasPlatformPermission, type PlatformPermission } from "./platform-roles";
import { clientIp } from "@/server/http/client-ip";
import { ensureSupportMembership } from "@/server/platform/support";
import {
  getSessionUser,
  listMerchantAccess,
  type MerchantAccess,
  type RequestMeta,
  type SessionUser,
} from "./service";

export const SESSION_COOKIE = "admin_session";

export async function requestMeta(): Promise<RequestMeta> {
  const h = await headers();
  return { ip: clientIp((name) => h.get(name)), userAgent: h.get("user-agent") };
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/admin",
    expires: expiresAt,
  });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete({ name: SESSION_COOKIE, path: "/admin" });
}

/** The signed-in staff user for this request, or null. Cached per request. */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return getSessionUser(getDb(), token);
});

/**
 * The login page for a signed-out request, with the page asked for as `next` when sign-in may go
 * back to it (#501): a link from the daily summary then opens its page after signing in.
 */
export async function loginRedirectPath(): Promise<string> {
  const path = (await headers()).get(REQUEST_PATH_HEADER) ?? "";
  return safeNext(path) === path && path !== "/admin" ? `/admin/login?next=${encodeURIComponent(path)}` : "/admin/login";
}

/** Use at the top of every admin page and server action. Redirects to the login page when signed out. */
export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect(await loginRedirectPath());
  return user;
}

export const getMerchantAccess = cache(async (user: SessionUser) => listMerchantAccess(getDb(), user));

export interface MerchantContext {
  user: SessionUser;
  access: MerchantAccess;
}

/**
 * The signed-in user and their access to the merchant in the URL. 404 when they have none, so slugs are
 * not probed. A platform admin opening a merchant gets a support membership there on first visit, so
 * what they change is attributed to them (ADR-033).
 */
export const requireMerchant = cache(async (slug: string): Promise<MerchantContext> => {
  const user = await requireUser();
  const found = (await getMerchantAccess(user)).find((m) => m.merchantSlug === slug);
  if (!found) notFound();
  let access = found;
  if (access.viaPlatform && !access.membershipId) {
    const membershipId = await ensureSupportMembership(getDb(), user.userId, access.merchantId);
    // Null only when the merchant was deleted since the access list was read.
    if (!membershipId) notFound();
    access = { ...access, membershipId };
  }
  return { user, access };
});

/** Use at the top of every platform console page and action. Everyone else, signed in or not, gets a 404. */
export async function requirePlatformAdmin(): Promise<SessionUser> {
  // Signed out is a 404 too, not the login redirect, so the console's addresses are not probed (#508).
  const user = await getCurrentUser();
  if (!user?.isPlatformAdmin) notFound();
  return user;
}

/** Page guard for a screen two roles open for different reasons (settings: quotas for admin, commission terms for finance). */
export async function requireAnyPlatformPermission(permissions: readonly PlatformPermission[]): Promise<SessionUser> {
  const user = await requirePlatformAdmin();
  if (!permissions.some((permission) => hasPlatformPermission(user.platformRole, permission))) notFound();
  return user;
}

/** Page guard for one platform screen: a platform admin whose role lacks the permission gets a 404, like everyone else (ADR-114). */
export async function requirePlatformPermission(permission: PlatformPermission): Promise<SessionUser> {
  const user = await requirePlatformAdmin();
  if (!hasPlatformPermission(user.platformRole, permission)) notFound();
  return user;
}
