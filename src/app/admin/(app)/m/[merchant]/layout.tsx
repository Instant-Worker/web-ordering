import type { CSSProperties } from "react";
import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { AgentPanel } from "@/components/admin/AgentPanel";
import { MerchantSwitcher } from "@/components/admin/MerchantSwitcher";
import { StudioNav } from "@/components/admin/StudioNav";
import { StudioTelemetry } from "@/components/admin/StudioTelemetry";
import { brandCssVars } from "@/lib/brand/palette";
import { agentEnabled } from "@/server/agent/access";
import { personaPermission, personas, type PersonaId } from "@/server/agent/personas";
import { hasPermission } from "@/server/auth/policy";
import { getMerchantAccess, requireMerchant } from "@/server/auth/session";
import { getBrand } from "@/server/brand/brand";
import { getDb } from "@/server/db/client";
import { studioNavFor } from "@/server/studio/nav-access";
import { summaryAllowed } from "@/server/owner-summary/access";
import { countPendingRefunds } from "@/server/payments/refunds";
import { listStores } from "@/server/stores/config";
import { storeReach } from "@/server/stores/reach";

export default async function MerchantLayout({
  children,
  params,
}: Readonly<{ children: React.ReactNode; params: Promise<{ merchant: string }> }>) {
  const { merchant: slug } = await params;
  const { user, access } = await requireMerchant(slug);
  const base = `/admin/m/${slug}`;
  const db = getDb();
  const [brand, merchants, stores, reach, pendingRefunds] = await Promise.all([
    getBrand(db, access.merchantId),
    getMerchantAccess(user),
    hasPermission(access, "store.read") ? listStores(db, access.merchantId, access.membershipId) : Promise.resolve([]),
    storeReach(access.merchantId, access.membershipId),
    // "Refund menunggu" under Hari ini, counted in the stores this login can access (#366); 0 without payment.config.
    countPendingRefunds(db, { merchantId: access.merchantId, membershipId: access.membershipId, permissions: access.permissions }),
  ]);
  // The WhatsApp summary covers every store, so staff limited to some stores get a 404 there (ADR-054).
  const summary = hasPermission(access, "report.read") && summaryAllowed(access, reach);
  // The agent is shown when it is on for this merchant and this login may ask it (AGT-11).
  const agentOn = Boolean(access.membershipId) && hasPermission(access, "report.read") && (await agentEnabled(slug));
  const groups = studioNavFor(base, access, { summary, pendingRefunds, agent: agentOn });
  // Staff limited to some stores see which ones under their role, so a store login names its store. The
  // store list already holds those stores when the login may read them; only without it ask for the names.
  const reachNames =
    reach === null || reach.size === 0
      ? []
      : stores.length
        ? stores
            .filter((store) => reach.has(store.id))
            .map((store) => store.name)
            .sort((a, b) => a.localeCompare(b, "id"))
        : (
            await db
              .selectFrom("stores")
              .select("name")
              .where("merchant_id", "=", access.merchantId)
              .where("id", "in", [...reach])
              .where("deleted_at", "is", null)
              .orderBy("name")
              .execute()
          ).map((store) => store.name);
  const roleName = access.roleName ?? "Admin platform";
  // The merchant's pages wear its brand colour; Studio's own header keeps Servana's (ADR-023).
  const style = brand
    ? ({
        ...brandCssVars(brand.palette),
        "--studio-primary": brand.palette.primaryText,
        "--studio-primary-strong": brand.palette.primaryStrong,
        "--studio-primary-soft": brand.palette.primarySoft,
      } as CSSProperties)
    : undefined;

  return (
    <div className="studio-shell" data-tabbar="true" style={style}>
      <StudioTelemetry userId={user.userId} role={access.roleName} merchantId={access.merchantId} merchantSlug={access.merchantSlug} />
      <StudioNav
        merchantName={brand?.name ?? access.merchantName}
        logoUrl={brand?.markUrl ?? null}
        roleName={reachNames.length ? `${roleName} · ${reachNames.join(", ")}` : roleName}
        groups={groups}
        switcher={
          <MerchantSwitcher
            currentSlug={slug}
            merchants={merchants.map((m) => ({ slug: m.merchantSlug, name: m.merchantName, status: m.merchantStatus }))}
            stores={stores.map((s) => ({ id: s.id, name: s.name, isActive: s.isActive }))}
            platformAdmin={user.isPlatformAdmin}
          />
        }
      />
      <div>
        {access.viaPlatform && (
          <p className="studio-platform-banner" data-status={access.merchantStatus}>
            <ShieldCheck size={18} aria-hidden="true" />
            <span>
              Anda membuka <strong>{access.merchantName}</strong> sebagai admin platform. Perubahan tercatat atas nama Anda.
              {access.merchantStatus !== "active" &&
                ` Merchant ini ${access.merchantStatus === "suspended" ? "ditangguhkan" : "ditutup"}: stafnya tidak bisa masuk dan tamu tidak bisa memesan.`}
            </span>
            <Link href={`/admin/platform/merchants/${slug}`}>Lihat di konsol</Link>
          </p>
        )}
        {children}
      </div>
      {agentOn ? <AgentPanel slug={slug} allowed={(Object.keys(personas) as PersonaId[]).filter((id) => hasPermission(access, personaPermission(id)))} /> : null}
    </div>
  );
}
