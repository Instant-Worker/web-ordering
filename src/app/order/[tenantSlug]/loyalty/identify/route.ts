import { NextResponse, type NextRequest } from "next/server";
import { configuredSender, otpSendingAvailable } from "@/server/crm/providers";
import { liveWhatsAppGuard } from "@/server/crm/wa-sender-state";
import { emailOptInAvailable, identifyGuest, loyaltyView } from "@/server/order/loyalty";
import { jsonBody, loyaltyFailure, loyaltyRequest, problem, setMemberCookie } from "@/server/order/loyalty-http";

// A guest types their number: a WhatsApp code goes out, or they are signed in when no code is needed.
// With `verify`, a guest signed in without a code asks for one to spend points (ADR-064).
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  const req = await loyaltyRequest(request, ctx.params, true);
  if (req instanceof NextResponse) return req;
  const body = await jsonBody(request);
  if (!body) return problem(400, "invalid_input", "Isi permintaan tidak valid.");
  try {
    const available = otpSendingAvailable();
    // The guard goes in, so a failing number pauses promos whichever path is failing (ADR-071).
    const result = await identifyGuest(
      req.db,
      req.slug,
      req.entry,
      { phone: body.phone, verify: body.verify, token: req.token, ip: req.ip },
      available ? configuredSender() : null,
      new Date(),
      available ? liveWhatsAppGuard(process.env) : null,
    );
    if (result.state === "code_sent") return NextResponse.json({ state: result.state, phone: result.phone, expiresAt: result.expiresAt, via: result.via, ...(result.email ? { email: result.email } : {}) });
    const response = NextResponse.json({ state: result.state, loyalty: await loyaltyView(req.db, req.slug, req.entry, result.token, available, new Date(), emailOptInAvailable(configuredSender())) });
    setMemberCookie(request, response, req.slug, result.token, result.expiresAt);
    return response;
  } catch (error) {
    return loyaltyFailure(error, req.slug, "identify");
  }
}
