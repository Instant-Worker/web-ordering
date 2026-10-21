import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCrmAccess } from "../../_lib/access";
import { loadPromoScreen } from "../../_lib/promo";
import { promoAgainId, promoSentence } from "../../_lib/promo-links";
import { getDb } from "@/server/db/client";
import { crmDb } from "@/server/crm/db";
import { getCampaign } from "@/server/crm/messaging";
import { PROMO_GROUPS } from "@/server/crm/promo-groups";
import { QuickPromo } from "../../_ui/QuickPromo";

export const metadata = { title: "Kirim promo · Servana Studio" };
// Counts and the control-group seed are made per opening.
export const dynamic = "force-dynamic";

export default async function QuickPromoPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { merchant: slug } = await params;
  // "Mau kirim apa?" on Hari ini or Ringkasan brings the sentence; the screen reads it on load (#544).
  const query = await searchParams;
  const sentence = promoSentence(query);
  const againId = promoAgainId(query);
  const { access, storeScope } = await requireCrmAccess(slug);
  const screen = await loadPromoScreen(access, storeScope);
  if (!screen) notFound();
  const base = `/admin/m/${slug}/crm`;
  // "Kirim lagi" picks the old promo's group; a quick promo is named after its group (sendQuickPromo).
  const again = againId ? await getCampaign(crmDb(getDb()), access.merchantId, againId) : null;
  const initialGroup = PROMO_GROUPS.find((g) => g.label === again?.name)?.key ?? null;
  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <Link href={`${base}/messages`} className="crm-back">
            ‹ Kirim pesan
          </Link>
          <h1>Kirim promo</h1>
          <p className="admin-muted">Pilih kepada siapa, hadiahnya, dan gaya pesan. Semua pesan lewat WhatsApp.</p>
        </div>
      </header>
      <QuickPromo slug={slug} screen={screen} programHref={`${base}/program`} initialSentence={sentence} initialGroup={initialGroup} />
    </>
  );
}
