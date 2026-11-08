import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { consumeRate } from "@/server/limits";
import { KDS_COOKIE, KDS_COOKIE_MAX_AGE_S, KdsScreenError, pairScreen } from "@/server/kds/screens";

export const dynamic = "force-dynamic";

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** A tablet types the pairing code once; the cookie then carries the screen across reloads and restarts. */
export async function POST(request: Request) {
  const db = getDb();
  if (!request.headers.get("content-type")?.includes("application/json")) return reply({ error: "Kirim kode sebagai JSON." }, 415);
  if (!(await consumeRate(db, "pairing_ip", clientIp((name) => request.headers.get(name)) ?? "unknown"))) {
    return reply({ error: "Terlalu banyak percobaan dari jaringan ini. Tunggu 15 menit, lalu coba lagi." }, 429);
  }
  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!code || code.length > 20) return reply({ error: "Isi kode pasang dari Studio, menu Dapur." }, 400);
  try {
    const { token } = await pairScreen(db, code);
    const response = reply({ ok: true });
    response.cookies.set(KDS_COOKIE, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: KDS_COOKIE_MAX_AGE_S,
    });
    return response;
  } catch (error) {
    if (error instanceof KdsScreenError) return reply({ error: error.message }, 400);
    throw error;
  }
}
