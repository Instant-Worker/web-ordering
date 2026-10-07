import "server-only";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { captureServerError } from "@/server/telemetry/posthog";
import { GuestLoyaltyError, MEMBER_COOKIE } from "./loyalty";
import { decodeEntryRequest, type EntryRequest } from "./menu";
import { ENTRY_COOKIE, entryCookiePath } from "./page-data";

/*
 * What the loyalty route handlers share: the error shape of the other guest routes, the entry link and
 * guest session from cookies, and the session cookie itself (HttpOnly, scoped to the merchant's pages).
 */

export const problem = (status: number, code: string, message: string, details?: Record<string, unknown>) =>
  NextResponse.json({ error: { code, message, details } }, { status });

export interface LoyaltyRequest {
  db: ReturnType<typeof getDb>;
  slug: string;
  entry: EntryRequest;
  token: string | null;
  ip: string;
}

/** Reads the cookies and the address, or answers the request itself when it cannot be served. */
export async function loyaltyRequest(request: NextRequest, params: Promise<{ tenantSlug: string }>, body: boolean): Promise<LoyaltyRequest | NextResponse> {
  if (!process.env.DATABASE_URL) return problem(503, "no_database", "Poin belum aktif di server ini.");
  // A JSON body cannot be sent cross-site without a preflight, so another site cannot act for the guest.
  if (body && !request.headers.get("content-type")?.startsWith("application/json")) return problem(415, "invalid_input", "Kirim sebagai JSON.");
  const { tenantSlug } = await params;
  const jar = await cookies();
  return {
    db: getDb(),
    slug: tenantSlug,
    entry: decodeEntryRequest(jar.get(ENTRY_COOKIE)?.value),
    token: jar.get(MEMBER_COOKIE)?.value ?? null,
    ip: clientIp((name) => request.headers.get(name)) ?? "unknown",
  };
}

export async function jsonBody(request: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    const value = (await request.json()) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function setMemberCookie(request: NextRequest, response: NextResponse, slug: string, token: string, expiresAt: Date): void {
  response.cookies.set(MEMBER_COOKIE, token, {
    path: entryCookiePath(slug),
    httpOnly: true,
    sameSite: "lax",
    secure: request.nextUrl.protocol === "https:",
    expires: expiresAt,
  });
}

export function clearMemberCookie(response: NextResponse, slug: string): void {
  response.cookies.delete({ name: MEMBER_COOKIE, path: entryCookiePath(slug) });
}

/** Turns a refusal into its answer; anything else is reported and answered with a general error. */
export function loyaltyFailure(error: unknown, slug: string, route: string): NextResponse {
  if (error instanceof GuestLoyaltyError) return problem(error.status, error.code, error.message, error.details);
  console.error(`guest loyalty ${route} failed`, error);
  captureServerError(error, { service: "order", tags: { route: `loyalty_${route}`, merchant_slug: slug } });
  return problem(500, "server_error", "Belum berhasil. Coba lagi.");
}
