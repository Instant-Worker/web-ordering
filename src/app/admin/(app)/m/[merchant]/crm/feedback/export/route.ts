import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { contactView } from "../../_lib/contact";
import { loadStoreNames } from "@/server/crm-bridge";
import { storesInScope } from "@/server/crm/scope";
import { getDb } from "@/server/db/client";
import { feedbackCsvLines, parseFeedbackQuery } from "@/server/feedback/feedback";
import { csvResponse } from "@/server/reports/csv";

// The feedback list as a spreadsheet, with the page's filter. Same access as the page: CRM read, and
// only the stores the staff member manages; the guest's contact as `feedbackContact` allows (#550).
export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await ctx.params;
  const { access, storeScope } = await requireCrmAccess(slug);
  const db = getDb();
  const allowed = storesInScope((await loadStoreNames(db, access.merchantId)).keys(), storeScope);
  const { filter } = parseFeedbackQuery(Object.fromEntries(new URL(request.url).searchParams), allowed);
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" }).format(new Date());
  return csvResponse(`penilaian-tamu-${access.merchantSlug}-${day}.csv`, await feedbackCsvLines(db, access.merchantId, filter, storeScope, contactView(access)));
}
