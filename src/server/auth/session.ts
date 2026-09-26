import "server-only";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { getDb } from "@/server/db/client";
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
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return { ip: forwarded || h.get("x-real-ip"), userAgent: h.get("user-agent") };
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

/** Use at the top of every admin page and server action. Redirects to the login page when signed out. */
export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/admin/login");
  return user;
}

export const getMerchantAccess = cache(async (user: SessionUser) => listMerchantAccess(getDb(), user));

export interface MerchantContext {
  user: SessionUser;
  access: MerchantAccess;
}

/** The signed-in user and their access to the merchant in the URL. 404 when they have none, so slugs are not probed. */
export async function requireMerchant(slug: string): Promise<MerchantContext> {
  const user = await requireUser();
  const access = (await getMerchantAccess(user)).find((m) => m.merchantSlug === slug);
  if (!access) notFound();
  return { user, access };
}
