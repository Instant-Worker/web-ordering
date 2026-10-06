import { notFound } from "next/navigation";
import { StorePicker } from "@/components/ordering/StorePicker";
import { getDb } from "@/server/db/client";
import { getOrderPage } from "@/server/order/page-data";
import { listGuestStores } from "@/server/order/stores";

export default async function StoresPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  const page = await getOrderPage(tenantSlug);
  // Only a merchant with more than one store open to guests has a store to pick (the demo menu has one).
  if (!page || !page.entry.canSwitchStore) notFound();
  const stores = await listGuestStores(getDb(), page.tenant.id);
  return <StorePicker stores={stores} currentCode={page.needsStoreChoice ? null : page.entry.storeCode} />;
}
