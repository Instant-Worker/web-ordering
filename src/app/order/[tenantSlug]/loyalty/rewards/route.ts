import { NextResponse, type NextRequest } from "next/server";
import { configuredSender, otpSendingAvailable } from "@/server/crm/providers";
import { emailOptInAvailable, loyaltyView, redeemGuestReward } from "@/server/order/loyalty";
import { jsonBody, loyaltyFailure, loyaltyRequest, problem } from "@/server/order/loyalty-http";

// The signed-in member buys a reward with points; a repeated tap returns the same voucher.
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  const req = await loyaltyRequest(request, ctx.params, true);
  if (req instanceof NextResponse) return req;
  const body = await jsonBody(request);
  if (!body) return problem(400, "invalid_input", "Isi permintaan tidak valid.");
  try {
    const voucher = await redeemGuestReward(req.db, req.slug, req.entry, req.token, { programId: body.programId, idempotencyKey: body.idempotencyKey, ip: req.ip });
    return NextResponse.json({ voucher, loyalty: await loyaltyView(req.db, req.slug, req.entry, req.token, otpSendingAvailable(), new Date(), emailOptInAvailable(configuredSender())) });
  } catch (error) {
    return loyaltyFailure(error, req.slug, "reward");
  }
}
