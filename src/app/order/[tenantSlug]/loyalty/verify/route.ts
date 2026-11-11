import { NextResponse, type NextRequest } from "next/server";
import { configuredSender, otpSendingAvailable } from "@/server/crm/providers";
import { emailOptInAvailable, loyaltyView, verifyGuest } from "@/server/order/loyalty";
import { jsonBody, loyaltyFailure, loyaltyRequest, problem, setMemberCookie } from "@/server/order/loyalty-http";

// The guest enters the WhatsApp code and is signed in with a verified number.
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  const req = await loyaltyRequest(request, ctx.params, true);
  if (req instanceof NextResponse) return req;
  const body = await jsonBody(request);
  if (!body) return problem(400, "invalid_input", "Isi permintaan tidak valid.");
  try {
    const session = await verifyGuest(req.db, req.slug, req.entry, { phone: body.phone, code: body.code, token: req.token, ip: req.ip, rejoin: body.rejoin, promo: body.promo });
    const response = NextResponse.json({ loyalty: await loyaltyView(req.db, req.slug, req.entry, session.token, otpSendingAvailable(), new Date(), emailOptInAvailable(configuredSender())) });
    setMemberCookie(request, response, req.slug, session.token, session.expiresAt);
    return response;
  } catch (error) {
    return loyaltyFailure(error, req.slug, "verify");
  }
}
