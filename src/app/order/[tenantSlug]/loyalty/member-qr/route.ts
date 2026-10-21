import { NextResponse, type NextRequest } from "next/server";
import { issueGuestMemberQr } from "@/server/order/loyalty";
import { jsonBody, loyaltyFailure, loyaltyRequest, problem } from "@/server/order/loyalty-http";

// "Poin saya" asks for a new member QR for the cashier to scan (#403): verified sessions only.
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, ctx: { params: Promise<{ tenantSlug: string }> }) {
  const req = await loyaltyRequest(request, ctx.params, true);
  if (req instanceof NextResponse) return req;
  if (!(await jsonBody(request))) return problem(400, "invalid_input", "Isi permintaan tidak valid.");
  try {
    const qr = await issueGuestMemberQr(req.db, req.slug, req.entry, req.token);
    return NextResponse.json(qr, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return loyaltyFailure(error, req.slug, "member_qr");
  }
}
