import { crmTabs } from "@/lib/studio/crm-tabs";
import { ensureMerchantProgram } from "@/server/crm-bridge";
import { getDb } from "@/server/db/client";
import { requireCrmAccess } from "./_lib/access";
import { CrmTabs } from "./_ui/CrmTabs";
import "./crm.css";

export default async function CrmLayout({ children, params }: Readonly<{ children: React.ReactNode; params: Promise<{ merchant: string }> }>) {
  const { merchant: slug } = await params;
  const { access } = await requireCrmAccess(slug);
  // The programme row is created here, before any CRM screen or action needs it, so it starts in the
  // mode of the merchant's business type (#405). An existing row is left as it is.
  const program = await ensureMerchantProgram(getDb(), access.merchantId);
  return (
    <div className="crm">
      <CrmTabs tabs={crmTabs(`/admin/m/${slug}/crm`, program.mode)} />
      {children}
    </div>
  );
}
