import Link from "next/link";
import { hasPermission } from "@/server/auth/policy";
import type { MerchantAccess } from "@/server/auth/service";
import { ensureMerchantProgram } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { readSavedProgram } from "@/server/crm/program";
import { getDb } from "@/server/db/client";
import { crmStoreScope } from "../crm/_lib/access";
import { loadStarterCard } from "../crm/_lib/starter";
import { loadReadyCards } from "../crm/_lib/suggestions";
import { PromoAsk } from "../crm/_ui/PromoAsk";
import { ReadySuggestions } from "../crm/_ui/ReadySuggestions";
import { StarterPack } from "../crm/_ui/StarterPack";

/**
 * The customers shortcut on Hari ini › Ringkasan (#400 unit 6; #544). The CRM tasks the spec counts
 * from this page (§10) start here: the starter pack itself (one tap), "Mau kirim apa?" and "Kirim promo"
 * straight to the promo screen, and the same ready cards as the CRM Ringkasan. Nothing for staff without
 * CRM access, or when there is nothing to do.
 */
export async function CustomersCard({ slug, access }: { slug: string; access: MerchantAccess }) {
  if (!hasPermission(access, "crm.read")) return null;
  const base = `/admin/m/${slug}/crm`;
  const storeScope = await crmStoreScope(access.merchantId, access.membershipId);
  const [program, starter, ready, loyalty] = await Promise.all([
    readSavedProgram(crmDb(getDb()), access.merchantId),
    loadStarterCard(access, storeScope),
    loadReadyCards(slug, access, storeScope),
    ensureMerchantProgram(getDb(), access.merchantId),
  ]);
  // The merchant's mode before anything is saved, as Ringkasan reads it (#601 sweep).
  const unit = loyalty.mode === "stamps" ? "stempel" : "poin";
  // Setting points up applies to every store and needs crm.write; so does the starter pack's button.
  const mayStart = !storeScope && hasPermission(access, "crm.write");
  const canSend = !storeScope && hasPermission(access, "crm.campaign");
  const startLink = !program && !starter && mayStart;
  if (!mayStart && !canSend && !ready.cards.length) return null;
  return (
    <div className="crm-ready-home">
      {/* Kept mounted once the pack is on, so its "Batalkan" toast survives the refresh. */}
      {mayStart && <StarterPack slug={slug} card={starter} settingsHref={`${base}/program#aturan-poin`} />}
      {startLink && (
        <section className="crm-card crm-ready-start crm-rise" aria-labelledby="pelanggan-mulai">
          <span className="crm-ready-tag">Pelanggan</span>
          <h2 id="pelanggan-mulai">Mulai program {unit}</h2>
          <p className="admin-muted">Tamu yang mengisi nomor HP saat pesan mengumpulkan {unit} dan bisa ditukar dengan hadiah. Anda bisa mengubahnya kapan saja.</p>
          <Link href={`${base}/program`} className="admin-button admin-button-link crm-ready-action">
            Mulai program {unit}
          </Link>
        </section>
      )}
      {canSend && <PromoAsk crmBase={base} id="hari-ini-ask" />}
      <ReadySuggestions slug={slug} data={ready} heading="Pelanggan: yang bisa Anda lakukan sekarang" />
      <Link href={base} className="crm-ready-more">
        Buka Pelanggan
      </Link>
    </div>
  );
}
