import { notFound } from "next/navigation";
import { StorePicker } from "@/components/ordering/StorePicker";
import { getDb } from "@/server/db/client";
import { getOrderPage } from "@/server/order/page-data";
import { listGuestStores } from "@/server/order/stores";

export default async function StoresPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  const page = await getOrderPage(tenantSlug);
  // The demo menu without a database has one made-up store and nothing to pick.
  if (!page || !process.env.DATABASE_URL) notFound();
  const stores = await listGuestStores(getDb(), page.tenant.id);
  return <StorePicker stores={stores} currentCode={page.needsStoreChoice ? null : page.entry.storeCode} />;
}
