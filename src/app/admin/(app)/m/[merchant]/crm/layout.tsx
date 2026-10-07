import { requireCrmAccess } from "./_lib/access";
import { CrmTabs, type CrmTab } from "./_ui/CrmTabs";
import "./crm.css";

export default async function CrmLayout({ children, params }: Readonly<{ children: React.ReactNode; params: Promise<{ merchant: string }> }>) {
  const { merchant: slug } = await params;
  await requireCrmAccess(slug);
  const base = `/admin/m/${slug}/crm`;
  const tabs: CrmTab[] = [
    { href: base, label: "Ringkasan" },
    { href: `${base}/customers`, label: "Pelanggan" },
    { href: `${base}/program`, label: "Poin & tier" },
    { href: `${base}/vouchers`, label: "Voucher" },
    { href: `${base}/win-campaigns`, label: "Hadiah order" },
    { href: `${base}/segments`, label: "Segmen" },
    { href: `${base}/messages`, label: "Pesan" },
    { href: `${base}/recommendations`, label: "Rekomendasi" },
    { href: `${base}/reports`, label: "Laporan" },
    { href: `${base}/feedback`, label: "Feedback" },
  ];
  return (
    <div className="crm">
      <CrmTabs tabs={tabs} />
      {children}
    </div>
  );
}
