import { randomUUID } from "node:crypto";
import type { NextResponse } from "next/server";

/*
 * The anonymous session of Kak Servi's web chat (ROB-02b, ROB-05a). A random id in an HttpOnly cookie limited to the
 * restaurant's own pages; it names the session the 30-message cap counts and the keyed hash in the offer log. Both web
 * routes (the message route and the offer route) read it here so the two agree on one session.
 */

export const SESSION_COOKIE = "kak_servi_session";
const DAY = 24 * 60 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The cookie's session when it is a UUID, otherwise a fresh one. `isNew` says the response must set the cookie. */
export function resolveSession(known: string | undefined): { sessionId: string; isNew: boolean } {
  return known && UUID.test(known) ? { sessionId: known, isNew: false } : { sessionId: randomUUID(), isNew: true };
}

export function setSessionCookie(response: NextResponse, session: { sessionId: string; isNew: boolean }, tenantSlug: string): NextResponse {
  if (session.isNew) response.cookies.set(SESSION_COOKIE, session.sessionId, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: `/order/${tenantSlug}`, maxAge: DAY });
  return response;
}
