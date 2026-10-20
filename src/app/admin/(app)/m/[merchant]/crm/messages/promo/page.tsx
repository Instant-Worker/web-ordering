import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCrmAccess } from "../../_lib/access";
import { loadPromoScreen } from "../../_lib/promo";
import { QuickPromo } from "../../_ui/QuickPromo";

export const metadata = { title: "Kirim promo · Servana Studio" };
// Counts and the control-group seed are made per opening.
export const dynamic = "force-dynamic";

export default async function QuickPromoPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, storeScope } = await requireCrmAccess(slug);
  const screen = await loadPromoScreen(access, storeScope);
  if (!screen) notFound();
  const base = `/admin/m/${slug}/crm`;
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
      <QuickPromo slug={slug} screen={screen} programHref={`${base}/program`} />
    </>
  );
}
