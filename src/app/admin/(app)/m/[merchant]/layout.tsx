import type { CSSProperties } from "react";
import { StudioNav, type StudioNavItem } from "@/components/admin/StudioNav";
import { StudioTelemetry } from "@/components/admin/StudioTelemetry";
import { brandCssVars } from "@/lib/brand/palette";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getBrand } from "@/server/brand/brand";
import { getDb } from "@/server/db/client";

export default async function MerchantLayout({
  children,
  params,
}: Readonly<{ children: React.ReactNode; params: Promise<{ merchant: string }> }>) {
  const { merchant: slug } = await params;
  const { user, access } = await requireMerchant(slug);
  const base = `/admin/m/${slug}`;
  const items: StudioNavItem[] = [{ href: `${base}/setup`, label: "Mulai", icon: "setup" }];
  if (hasPermission(access, "menu.read")) items.push({ href: `${base}/menu`, label: "Menu", icon: "menu" });
  if (hasPermission(access, "stock.manage")) items.push({ href: `${base}/stock`, label: "Stok", icon: "stock" });
  if (hasPermission(access, "store.read")) {
    items.push({ href: `${base}/stores`, label: "Toko", icon: "stores" });
    items.push({ href: `${base}/settings`, label: "Pengaturan", icon: "settings" });
  }
  if (hasPermission(access, "payment.config")) items.push({ href: `${base}/payments`, label: "Pembayaran", icon: "payments" });
  if (hasPermission(access, "charge.config")) items.push({ href: `${base}/charges`, label: "Pajak & biaya", icon: "charges" });
  if (hasPermission(access, "brand.manage") || hasPermission(access, "store.write")) {
    items.push({ href: `${base}/brand`, label: "Brand", icon: "brand" });
    items.push({ href: `${base}/receipt`, label: "Struk", icon: "receipt" });
  }
  if (hasPermission(access, "crm.read")) items.push({ href: `${base}/crm`, label: "Pelanggan", icon: "crm" });
  if (hasPermission(access, "staff.manage")) items.push({ href: `${base}/staff`, label: "Staf", icon: "staff" });
  items.push({ href: `${base}/qr`, label: "QR", icon: "qr" });

  const brand = await getBrand(getDb(), access.merchantId);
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
        roleName={access.roleName ?? "Admin platform"}
        items={items}
      />
      <div>{children}</div>
    </div>
  );
}
