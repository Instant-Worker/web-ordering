import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getOrderInterpreter } from "@/server/ai/order-agent";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { decodeEntryRequest } from "@/server/order/menu";
import { ENTRY_COOKIE } from "@/server/order/page-data";
import { GuestOrderError, findEntry, findMerchant } from "@/server/order/place";
import { kakServiPersona } from "@/server/robot/settings";
import { answerWebChat, MAX_WEB_TEXT } from "@/server/robot/web-chat";
import { resolveSession, SESSION_COOKIE, setSessionCookie } from "@/server/robot/web-session";
import { captureServerError } from "@/server/telemetry/posthog";

// Kak Servi's web chat (ROB-02b, ADR-107). The model and its key stay here; the browser gets typed cart actions.
export const dynamic = "force-dynamic";

const problem = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  NextResponse.json({ error: { code, message, ...extra } }, { status });

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  if (!process.env.DATABASE_URL) return problem(503, "no_database", "Pemesanan online belum aktif di server ini.");
  if (!request.headers.get("content-type")?.startsWith("application/json")) return problem(415, "invalid_input", "Kirim pesan sebagai JSON.");
  const { tenantSlug } = await ctx.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return problem(400, "invalid_input", "Isi permintaan tidak valid.");
  }
  const raw = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  if (typeof raw.text !== "string" || !raw.text.trim() || raw.text.length > MAX_WEB_TEXT) return problem(400, "invalid_input", `Tulis pesan 1 sampai ${MAX_WEB_TEXT} huruf.`);
  const db = getDb();
  let merchantId: string | null = null;
  try {
    const jar = await cookies();
    const merchant = await findMerchant(db, tenantSlug);
    merchantId = merchant.id;
    const entry = await findEntry(db, merchant.id, decodeEntryRequest(jar.get(ENTRY_COOKIE)?.value));
    // The price channel is the link's own; the browser's choice only picks among the channels the link has.
    const channel = entry.channels.find((c) => c === raw.channel) ?? entry.channels[0] ?? "takeaway";
    const session = resolveSession(jar.get(SESSION_COOKIE)?.value);
    const sessionId = session.sessionId;
    const outcome = await answerWebChat(db, {
      merchantId: merchant.id,
      storeId: entry.storeId,
      channel,
      text: raw.text,
      sessionId,
      ip: clientIp((name) => request.headers.get(name)),
      reader: getOrderInterpreter(process.env),
    });
    const response =
      outcome.kind === "limited"
        ? problem(429, "rate_limited", "Terlalu banyak pesan. Coba lagi nanti.", { scope: outcome.scope })
        : NextResponse.json(outcome);
    return setSessionCookie(response, session, tenantSlug);
  } catch (error) {
    if (error instanceof GuestOrderError) return problem(error.status, error.code, error.message);
    console.error("kak servi chat failed", error);
    captureServerError(error, { service: "order", tags: { route: "kak_servi_chat", merchant_slug: tenantSlug } });
    // The merchant may have renamed the character; fall back to the default name if even that read fails.
    const name = merchantId ? await kakServiPersona(db, merchantId).then((persona) => persona.name, () => "Kak Servi") : "Kak Servi";
    return problem(500, "server_error", `${name} belum bisa menjawab. Coba lagi.`);
  }
}
