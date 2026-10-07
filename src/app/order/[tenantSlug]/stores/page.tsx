import { notFound, redirect } from "next/navigation";
import { StorePicker } from "@/components/ordering/StorePicker";
import { getDb } from "@/server/db/client";
import { getOrderPage } from "@/server/order/page-data";
import { listGuestStores } from "@/server/order/stores";

export default async function StoresPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  const page = await getOrderPage(tenantSlug);
  if (!page) notFound();
  // Only a merchant with more than one store open to guests has a store to pick (the demo menu has one);
  // with one left, say after a store closed while the guest had the menu open, the menu is the answer.
  if (!page.entry.canSwitchStore) redirect(`/order/${encodeURIComponent(tenantSlug)}/menu`);
  const stores = await listGuestStores(getDb(), page.tenant.id);
  return <StorePicker stores={stores} currentCode={page.needsStoreChoice || page.staleChoice ? null : page.entry.storeCode} />;
}
