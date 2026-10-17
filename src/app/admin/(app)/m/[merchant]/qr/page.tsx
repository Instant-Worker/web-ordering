import { redirect } from "next/navigation";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listStores } from "@/server/stores/config";

/**
 * Tables and QR moved to each store's "Meja & QR" tab (ADR-059). Old links and the navigation still
 * open `/qr`: one store goes straight to its tab, several to the store list.
 */
export default async function QrPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  const stores = (await listStores(getDb(), access.merchantId, access.membershipId)).filter((store) => store.isActive);
  redirect(stores.length === 1 ? `/admin/m/${slug}/stores/${stores[0].id}/meja` : `/admin/m/${slug}/stores`);
}
