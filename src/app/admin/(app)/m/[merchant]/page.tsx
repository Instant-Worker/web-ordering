import { redirect } from "next/navigation";
import { hasPermission } from "@/server/auth/policy";
import { studioLandingHref } from "@/lib/studio/nav";
import { requireMerchant } from "@/server/auth/session";
import { AgentHero } from "@/components/admin/agent/AgentHero";
import { agentEnabled } from "@/server/agent/access";
import { NegativeStockNotice } from "@/components/admin/NegativeStockNotice";
import { PaymentFallbackBanner } from "@/components/admin/PaymentFallbackBanner";
import { negativeStockStores } from "@/server/costing/ingredients";
import { getDb } from "@/server/db/client";
import { onlinePaymentFallback } from "@/server/payments/fallback";
import { homePerformance } from "@/server/reports/performance";
import { storeReach } from "@/server/stores/reach";
import { getOnboardingChecklist } from "@/server/onboarding/checklist";
import { PerformanceCard } from "./_home/PerformanceCard";
import { SetupCard } from "./_home/SetupCard";
import { CardVisibilityButton } from "./_home/CardVisibilityButton";
import { showSetupCardAction } from "./_home/setup-actions";
import { orderBaseUrl } from "./order-base-url";
import { TodayCard } from "./_home/TodayCard";
import { StaffCard } from "./_home/StaffCard";
import { QuotaBanner } from "./_home/QuotaBanner";
import { CustomersCard } from "./_home/CustomersCard";
import "./crm/crm.css";
import "./_home/home.css";
import "../../../onboarding.css";

export const metadata = { title: "Ringkasan · Servana Studio" };

/**
 * The merchant's address. Staff who may read sales (`report.read`) see how the last week went; for
 * everyone else no report query runs and the address opens the first page they may use.
 */
export default async function MerchantHome({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  const performance = await homePerformance(getDb(), access, () => storeReach(access.merchantId, access.membershipId));
  if (!performance) {
    const base = `/admin/m/${slug}`;
    // The first page they may use; a CRM-only role used to fall through to the sign-up steps and loop (#548).
    redirect(studioLandingHref(base, (code) => hasPermission(access, code)) ?? `${base}/setup`);
  }
  // "Siap terima pesanan" for staff who can act on it, until every step is done (#159).
  // Counted in the stores this person manages, the same scope "Hapus pesanan uji" deletes in.
  const reach = hasPermission(access, "store.write") ? await storeReach(access.merchantId, access.membershipId) : null;
  const checklist = hasPermission(access, "store.write")
    ? await getOnboardingChecklist(getDb(), access.merchantId, reach ? [...reach] : null)
    : null;
  const baseUrl = checklist && !checklist.finished ? await orderBaseUrl() : null;
  // Owners, brand admins and store managers learn that guests pay at the counter while no gateway is on
  // (ADR-034), or cannot order at all while the till cannot take money either (#201; PM 19 Okt 2026).
  // Roles can be renamed, so the test is the permissions those roles hold.
  const canAct = hasPermission(access, "payment.config") || hasPermission(access, "store.write");
  const fallback = canAct && (await onlinePaymentFallback(getDb(), access.merchantId));
  // Ingredients below zero at any branch this person manages (#455).
  const minus = hasPermission(access, "stock.manage") ? await negativeStockStores(getDb(), { merchantId: access.merchantId, membershipId: access.membershipId }) : [];
  const agentOn = Boolean(access.membershipId) && hasPermission(access, "report.read") && (await agentEnabled(slug));
  const stores = performance.stores;
  // One store named like the merchant: saying it twice reads as a mistake.
  const where = stores.length === 1 ? (stores[0].name === access.merchantName ? "" : ` di ${stores[0].name}`) : stores.length > 1 ? ` di ${stores.length} cabang` : "";

  return (
    <div className="crm home">
      <header className="crm-head crm-rise">
        <div>
          <h1>Ringkasan</h1>
          <p className="admin-muted">
            Ringkasan penjualan {access.merchantName}
            {where}, dihitung sama seperti laporan penjualan: hanya pesanan yang sudah dibayar.
          </p>
        </div>
      </header>
      {fallback && <PaymentFallbackBanner slug={slug} fallback={fallback} />}
      <NegativeStockNotice slug={slug} stores={minus} />
      <QuotaBanner slug={slug} access={access} />
      {agentOn && <AgentHero />}
      {checklist && !checklist.finished && (
        <SetupCard
          slug={slug}
          access={access}
          checklist={checklist}
          businessWide={reach === null}
          guestUrl={baseUrl ? `${baseUrl.replace(/\/+$/, "")}/order/${encodeURIComponent(slug)}` : null}
        />
      )}
      {/* Hidden with steps left: the card holds the only way to a test order, so it can come back (#332). */}
      {checklist && checklist.hidden && checklist.doneCount < checklist.steps.length && reach === null && (
        <CardVisibilityButton className="setup-card-restore" action={showSetupCardAction.bind(null, slug)} label="Tampilkan lagi">
          <span className="admin-muted">Kartu &ldquo;Siap terima pesanan&rdquo; disembunyikan.</span>
        </CardVisibilityButton>
      )}
      <StaffCard slug={slug} access={access} />
      <TodayCard slug={slug} today={performance.today} />
      <CustomersCard slug={slug} access={access} />
      <PerformanceCard slug={slug} performance={performance} />
    </div>
  );
}
