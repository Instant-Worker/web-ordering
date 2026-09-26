import { StudioNav, type StudioNavItem } from "@/components/admin/StudioNav";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";

export default async function MerchantLayout({
  children,
  params,
}: Readonly<{ children: React.ReactNode; params: Promise<{ merchant: string }> }>) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  const base = `/admin/m/${slug}`;
  const items: StudioNavItem[] = [{ href: `${base}/setup`, label: "Mulai", icon: "setup" }];
  if (hasPermission(access, "menu.read")) items.push({ href: `${base}/menu`, label: "Menu", icon: "menu" });
  if (hasPermission(access, "store.read")) {
    items.push({ href: `${base}/stores`, label: "Toko", icon: "stores" });
    items.push({ href: `${base}/settings`, label: "Pengaturan", icon: "settings" });
  }
  if (hasPermission(access, "payment.config")) items.push({ href: `${base}/payments`, label: "Pembayaran", icon: "payments" });
  if (hasPermission(access, "charge.config")) items.push({ href: `${base}/charges`, label: "Pajak & biaya", icon: "charges" });
  items.push({ href: `${base}/qr`, label: "QR", icon: "qr" });
  if (hasPermission(access, "crm.read")) items.push({ href: `${base}/crm`, label: "Pelanggan", icon: "crm" });

  return (
    <div className="studio-shell">
      <StudioNav merchantName={access.merchantName} roleName={access.roleName ?? "Admin platform"} items={items} />
      <div>{children}</div>
    </div>
  );
}
