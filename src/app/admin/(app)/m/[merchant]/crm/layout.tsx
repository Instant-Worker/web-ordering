import { notFound } from "next/navigation";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { CrmTabs, type CrmTab } from "./_ui/CrmTabs";
import "./crm.css";

export default async function CrmLayout({ children, params }: Readonly<{ children: React.ReactNode; params: Promise<{ merchant: string }> }>) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "crm.read")) notFound();
  const base = `/admin/m/${slug}/crm`;
  const tabs: CrmTab[] = [
    { href: base, label: "Ringkasan" },
    { href: `${base}/customers`, label: "Pelanggan" },
    { href: `${base}/program`, label: "Poin & tier" },
    { href: `${base}/vouchers`, label: "Voucher" },
    { href: `${base}/segments`, label: "Segmen" },
    { href: `${base}/messages`, label: "Pesan" },
    { href: `${base}/recommendations`, label: "Rekomendasi" },
  ];
  return (
    <div className="crm">
      <CrmTabs tabs={tabs} />
      {children}
    </div>
  );
}
