import { NextResponse, type NextRequest } from "next/server";
import { configuredSender, otpSendingAvailable } from "@/server/crm/providers";
import { emailOptInAvailable, loyaltyView, signOutGuest } from "@/server/order/loyalty";
import { clearMemberCookie, loyaltyFailure, loyaltyRequest } from "@/server/order/loyalty-http";

// The guest's points, tier, vouchers and rewards at this store (ADR-035). Always read fresh.
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  const req = await loyaltyRequest(request, ctx.params, false);
  if (req instanceof NextResponse) return req;
  try {
    return NextResponse.json({ loyalty: await loyaltyView(req.db, req.slug, req.entry, req.token, otpSendingAvailable(), new Date(), emailOptInAvailable(configuredSender())) });
  } catch (error) {
    return loyaltyFailure(error, req.slug, "view");
  }
}

/** Signs this browser out of the member's points. */
export async function DELETE(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  const req = await loyaltyRequest(request, ctx.params, false);
  if (req instanceof NextResponse) return req;
  try {
    await signOutGuest(req.db, req.slug, req.token);
    const response = NextResponse.json({ ok: true });
    clearMemberCookie(response, req.slug);
    return response;
  } catch (error) {
    return loyaltyFailure(error, req.slug, "sign_out");
  }
}
