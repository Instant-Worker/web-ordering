import { crmTabs } from "@/lib/studio/crm-tabs";
import { requireCrmAccess } from "./_lib/access";
import { CrmTabs } from "./_ui/CrmTabs";
import "./crm.css";

export default async function CrmLayout({ children, params }: Readonly<{ children: React.ReactNode; params: Promise<{ merchant: string }> }>) {
  const { merchant: slug } = await params;
  await requireCrmAccess(slug);
  return (
    <div className="crm">
      <CrmTabs tabs={crmTabs(`/admin/m/${slug}/crm`)} />
      {children}
    </div>
  );
}
