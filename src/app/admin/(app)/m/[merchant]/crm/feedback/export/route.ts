import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { loadStoreNames } from "@/server/crm-bridge";
import { storesInScope } from "@/server/crm/scope";
import { getDb } from "@/server/db/client";
import { feedbackCsv, parseFeedbackQuery } from "@/server/feedback/feedback";

// The feedback list as a spreadsheet, with the page's filter. Same access as the page: CRM read, and
// only the stores the staff member manages.
export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await ctx.params;
  const { access, storeScope } = await requireCrmAccess(slug);
  const db = getDb();
  const allowed = storesInScope((await loadStoreNames(db, access.merchantId)).keys(), storeScope);
  const { filter } = parseFeedbackQuery(Object.fromEntries(new URL(request.url).searchParams), allowed);
  const csv = await feedbackCsv(db, access.merchantId, filter, storeScope);
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" }).format(new Date());
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="feedback-${access.merchantSlug}-${day}.csv"`,
      "cache-control": "private, no-store",
    },
  });
}
