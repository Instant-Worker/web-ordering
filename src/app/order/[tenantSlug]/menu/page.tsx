import { redirect } from "next/navigation";
import { MenuExperience } from "@/components/ordering/MenuExperience";
import { getOrderPage } from "@/server/order/page-data";

export default async function MenuPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  // The merchant's own link at a merchant with several stores: the guest picks a store first.
  if ((await getOrderPage(tenantSlug))?.needsStoreChoice) redirect(`/order/${encodeURIComponent(tenantSlug)}/stores`);
  return <MenuExperience />;
}
