import type { CSSProperties } from "react";
import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { MerchantSwitcher } from "@/components/admin/MerchantSwitcher";
import { StudioNav, type StudioNavItem } from "@/components/admin/StudioNav";
import { StudioTelemetry } from "@/components/admin/StudioTelemetry";
import { brandCssVars } from "@/lib/brand/palette";
import { hasPermission } from "@/server/auth/policy";
import { stockPageAccess } from "@/server/menu/stock-access";
import { getMerchantAccess, requireMerchant } from "@/server/auth/session";
import { getBrand } from "@/server/brand/brand";
import { getDb } from "@/server/db/client";
import { summaryAllowed } from "@/server/owner-summary/access";
import { listStores } from "@/server/stores/config";
import { storeReach } from "@/server/stores/reach";

export default async function MerchantLayout({
  children,
  params,
}: Readonly<{ children: React.ReactNode; params: Promise<{ merchant: string }> }>) {
  const { merchant: slug } = await params;
  const { user, access } = await requireMerchant(slug);
  const base = `/admin/m/${slug}`;
  const items: StudioNavItem[] = [];
  // The home page shows the performance card to staff who may read sales; everyone else is sent on.
  if (hasPermission(access, "report.read")) items.push({ href: base, label: "Ringkasan", icon: "home" });
  items.push({ href: `${base}/setup`, label: "Mulai", icon: "setup" });
  if (hasPermission(access, "menu.read")) {
    items.push({ href: `${base}/menu`, label: "Menu", icon: "menu" });
    items.push({ href: `${base}/banners`, label: "Banner", icon: "banners" });
  }
  // Stok also opens with `menu.availability` alone, for its "Habis" switches (stockPageAccess).
  if (stockPageAccess(access)) items.push({ href: `${base}/stock`, label: "Stok", icon: "stock" });
  if (hasPermission(access, "store.read")) {
    items.push({ href: `${base}/stores`, label: "Toko", icon: "stores" });
    items.push({ href: `${base}/forms`, label: "Form pesanan", icon: "forms" });
    items.push({ href: `${base}/closures`, label: "Penutupan", icon: "closures" });
    items.push({ href: `${base}/settings`, label: "Pengaturan", icon: "settings" });
  }
  if (hasPermission(access, "payment.config")) items.push({ href: `${base}/payments`, label: "Pembayaran", icon: "payments" });
  if (hasPermission(access, "charge.config")) items.push({ href: `${base}/charges`, label: "Pajak & biaya", icon: "charges" });
  if (hasPermission(access, "promotion.manage")) items.push({ href: `${base}/promotions`, label: "Promo", icon: "promotions" });
  if (hasPermission(access, "brand.manage") || hasPermission(access, "store.write")) {
    items.push({ href: `${base}/brand`, label: "Brand", icon: "brand" });
    items.push({ href: `${base}/receipt`, label: "Struk", icon: "receipt" });
  }
  if (hasPermission(access, "report.read")) {
    items.push({ href: `${base}/orders`, label: "Order", icon: "orders" });
    items.push({ href: `${base}/sales`, label: "Laporan", icon: "reports" });
    items.push({ href: `${base}/anomalies`, label: "Shift kasir", icon: "anomalies" });
    // The summary covers every store, so staff limited to some stores get a 404 there (ADR-054).
    if (summaryAllowed(access, await storeReach(access.merchantId, access.membershipId))) {
      items.push({ href: `${base}/ringkasan-harian`, label: "Ringkasan WA", icon: "summary" });
    }
  }
  if (hasPermission(access, "crm.read")) items.push({ href: `${base}/crm`, label: "Pelanggan", icon: "crm" });
  if (hasPermission(access, "staff.manage")) items.push({ href: `${base}/staff`, label: "Staf", icon: "staff" });
  items.push({ href: `${base}/qr`, label: "QR", icon: "qr" });

  const db = getDb();
  const [brand, merchants, stores, reach] = await Promise.all([
    getBrand(db, access.merchantId),
    getMerchantAccess(user),
    hasPermission(access, "store.read") ? listStores(db, access.merchantId, access.membershipId) : Promise.resolve([]),
    storeReach(access.merchantId, access.membershipId),
  ]);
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
    <div className="studio-shell" style={style}>
      <StudioTelemetry userId={user.userId} role={access.roleName} merchantId={access.merchantId} merchantSlug={access.merchantSlug} />
      <StudioNav
        merchantName={brand?.name ?? access.merchantName}
        logoUrl={brand?.markUrl ?? null}
        roleName={reachNames.length ? `${roleName} · ${reachNames.join(", ")}` : roleName}
        items={items}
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
    </div>
  );
}
