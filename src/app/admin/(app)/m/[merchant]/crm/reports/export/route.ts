import type { NextRequest } from "next/server";
import { customerExportAllowed, requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { fullContactAllowed } from "@/app/admin/(app)/m/[merchant]/crm/_lib/contact";
import { ensureMerchantProgram, loadStoreNames } from "@/server/crm-bridge";
import { loyaltyWords } from "@/server/crm/labels";
import { crmDb } from "@/server/crm/db";
import { loyaltyExportColumns, memberReportCsv, parseMemberFilters, parsePointsFilters, pointLedgerCsv, toWibDay, wantsFullContact } from "@/server/crm/member-report";
import { getDb } from "@/server/db/client";
import { staffActor } from "@/server/telemetry/staff";
import { trackServer } from "@/server/telemetry/posthog";

// CSV of the member report or the point ledger, with the filters on screen (#99). Only the owner (and
// platform support) may download it (#550). The file shows contact as the screen did: in full when
// "Tampilkan kontak lengkap" is on, which Daftar pelanggan's download always asks for (#551).
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const context = await requireCrmAccess(slug);
  if (!(await customerExportAllowed(context.access))) return new Response("Unduhan data pelanggan hanya untuk pemilik usaha.", { status: 403 });
  const search = request.nextUrl.searchParams;
  const report = search.get("report");
  if (report !== "members" && report !== "points") return new Response("Laporan tidak dikenal.", { status: 400 });

  const merchantId = context.access.merchantId;
  const fullContact = fullContactAllowed(context.access, wantsFullContact(search));
  const [stores, program] = await Promise.all([loadStoreNames(getDb(), merchantId), ensureMerchantProgram(getDb(), merchantId)]);
  const words = loyaltyWords(program.mode);
  const options = { scope: context.storeScope, fullContact, storeName: (id: string | null) => (id ? (stores.get(id) ?? "") : ""), ...loyaltyExportColumns(program.mode) };
  const crm = crmDb(getDb());
  let result: { csv: string; rows: number };
  let filename: string;
  if (report === "members") {
    result = await memberReportCsv(crm, merchantId, parseMemberFilters(search, program.mode), options);
    filename = `pelanggan-${slug}-${toWibDay(new Date())}.csv`;
  } else {
    const filters = parsePointsFilters(search);
    result = await pointLedgerCsv(crm, merchantId, filters, options);
    filename = `${words.unit}-${slug}-${filters.from}-${filters.to}.csv`;
  }

  // A bulk export of personal data: record who took it and how much, never what was in it.
  trackServer(
    "crm.report_exported",
    { merchant_id: merchantId, role: context.access.roleName, report, rows: result.rows, full_contact: fullContact },
    staffActor(context),
  );
  return new Response(result.csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename.replace(/[^a-z0-9._-]/gi, "-")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
