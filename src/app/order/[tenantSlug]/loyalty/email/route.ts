import { after, NextResponse, type NextRequest } from "next/server";
import { configuredSender, otpSendingAvailable } from "@/server/crm/providers";
import { emailOptInAvailable, loyaltyView, requestGuestEmail, sendDueEmailConfirmations, stopGuestEmailPromo } from "@/server/order/loyalty";
import { jsonBody, loyaltyFailure, loyaltyRequest, problem } from "@/server/order/loyalty-http";

// The optional email in Poin saya (#630, ADR-080). POST asks for a confirmation link; DELETE stops email promos.
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  const req = await loyaltyRequest(request, ctx.params, true);
  if (req instanceof NextResponse) return req;
  const body = await jsonBody(request);
  if (!body) return problem(400, "invalid_input", "Isi permintaan tidak valid.");
  try {
    const sender = configuredSender();
    const now = new Date();
    const { merchantId, ...sent } = await requestGuestEmail(req.db, req.slug, req.entry, req.token, { email: body.email, promo: body.promo, ip: req.ip }, sender, now);
    // The email goes after the answer, for every request alike, and only this merchant's (ADR-080); the
    // CRM tick catches anything missed.
    after(() => sendDueEmailConfirmations(req.db, sender, undefined, undefined, merchantId).catch((error) => console.error("email confirmation send failed", error instanceof Error ? error.message : error)));
    return NextResponse.json({ email: sent, loyalty: await loyaltyView(req.db, req.slug, req.entry, req.token, otpSendingAvailable(), now, emailOptInAvailable(sender)) });
  } catch (error) {
    return loyaltyFailure(error, req.slug, "email");
  }
}

export async function DELETE(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  const req = await loyaltyRequest(request, ctx.params, false);
  if (req instanceof NextResponse) return req;
  try {
    const now = new Date();
    await stopGuestEmailPromo(req.db, req.slug, req.entry, req.token, req.ip, now);
    return NextResponse.json({ loyalty: await loyaltyView(req.db, req.slug, req.entry, req.token, otpSendingAvailable(), now, emailOptInAvailable(configuredSender())) });
  } catch (error) {
    return loyaltyFailure(error, req.slug, "email_stop");
  }
}
