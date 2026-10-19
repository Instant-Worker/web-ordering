import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import "@/app/admin/(app)/m/[merchant]/crm/crm.css";

/** Saran tambahan sits under Menu (#400) but is still CRM data, behind CRM read access and styles. */
export default async function SuggestionsLayout({ children, params }: Readonly<{ children: React.ReactNode; params: Promise<{ merchant: string }> }>) {
  const { merchant: slug } = await params;
  await requireCrmAccess(slug);
  return <div className="crm">{children}</div>;
}
