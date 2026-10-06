import { redirect } from "next/navigation";
import { MenuExperience } from "@/components/ordering/MenuExperience";
import { getDb } from "@/server/db/client";
import { getOrderPage } from "@/server/order/page-data";
import { storeTakesReservations } from "@/server/reservations/book";

export default async function MenuPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  const page = await getOrderPage(tenantSlug);
  // The merchant's own link at a merchant with several stores: the guest picks a store first.
  if (page?.needsStoreChoice) redirect(`/order/${encodeURIComponent(tenantSlug)}/stores`);
  const reservable = page && process.env.DATABASE_URL ? await storeTakesReservations(getDb(), page.tenant.id, page.entry.storeId) : false;
  const reservationHref = reservable && page ? `/order/${encodeURIComponent(tenantSlug)}/reservation?store=${encodeURIComponent(page.entry.storeCode)}` : null;
  return <MenuExperience reservationHref={reservationHref} />;
}
