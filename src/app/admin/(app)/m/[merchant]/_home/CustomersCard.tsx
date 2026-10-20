import Link from "next/link";
import { hasPermission } from "@/server/auth/policy";
import type { MerchantAccess } from "@/server/auth/service";
import { crmDb } from "@/server/crm/db";
import { readSavedProgram } from "@/server/crm/program";
import { getDb } from "@/server/db/client";
import { crmStoreScope } from "../crm/_lib/access";
import { loadReadyCards } from "../crm/_lib/suggestions";
import { ReadySuggestions } from "../crm/_ui/ReadySuggestions";

/**
 * The customers shortcut on Hari ini › Ringkasan (#400 unit 6; persona test of unit 1, finding 1):
 * the CRM tasks the spec counts from this page (§10) start here, not three taps away under
 * Pelanggan. Before points are set up it offers to start them; afterwards it shows the same ready
 * cards as the CRM Ringkasan, so a ready promo is two taps from Hari ini. Nothing for staff without
 * CRM access, or when there is nothing to do.
 */
export async function CustomersCard({ slug, access }: { slug: string; access: MerchantAccess }) {
  if (!hasPermission(access, "crm.read")) return null;
  const base = `/admin/m/${slug}/crm`;
  const storeScope = await crmStoreScope(access.merchantId, access.membershipId);
  const program = await readSavedProgram(crmDb(getDb()), access.merchantId);
  if (!program) {
    // Setting points up applies to every store and needs crm.write.
    if (storeScope || !hasPermission(access, "crm.write")) return null;
    return (
      <section className="crm-card crm-ready-start crm-rise" aria-labelledby="pelanggan-mulai">
        <span className="crm-ready-tag">Pelanggan</span>
        <h2 id="pelanggan-mulai">Mulai program poin</h2>
        <p className="admin-muted">Tamu yang mengisi nomor HP saat pesan mengumpulkan poin dan bisa ditukar dengan hadiah. Anda bisa mengubahnya kapan saja.</p>
        <Link href={`${base}/program`} className="admin-button admin-button-link crm-ready-action">
          Mulai program poin
        </Link>
      </section>
    );
  }
  const ready = await loadReadyCards(slug, access, storeScope);
  if (!ready.cards.length) return null;
  return (
    <div className="crm-ready-home">
      <ReadySuggestions slug={slug} data={ready} heading="Pelanggan: yang bisa Anda lakukan sekarang" />
      <Link href={base} className="crm-ready-more">
        Buka Pelanggan
      </Link>
    </div>
  );
}
