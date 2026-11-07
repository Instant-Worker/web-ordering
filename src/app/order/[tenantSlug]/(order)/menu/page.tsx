import { redirect } from "next/navigation";
import { StaleTableQr } from "@/components/ordering/StaleTableQr";
import { MenuExperience } from "@/components/ordering/MenuExperience";
import { getDb } from "@/server/db/client";
import { getGuestBanners, getOrderPage } from "@/server/order/page-data";
import { isWebEnabled } from "@/server/robot/settings";
import { storeTakesReservations } from "@/server/reservations/book";

export default async function MenuPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  const page = await getOrderPage(tenantSlug);
  const base = `/order/${encodeURIComponent(tenantSlug)}`;
  // A table QR that no longer works says so; the plain link would let the guest order without a table (#647).
  if (page?.staleTable) return <StaleTableQr />;
  // The store the guest picked has closed: the plain link clears the pick and lets them choose again.
  if (page?.staleChoice) redirect(base);
  // The merchant's own link at a merchant with several stores: the guest picks a store first.
  if (page?.needsStoreChoice) redirect(`${base}/stores`);
  const reservable = page && process.env.DATABASE_URL ? await storeTakesReservations(getDb(), page.tenant.id, page.entry.storeId) : false;
  const reservationHref = reservable && page ? `${base}/reservation?store=${encodeURIComponent(page.entry.storeCode)}` : null;
  // Only banners running at this store now reach the browser; the layout 404s when there is no page.
  const banners = page ? await getGuestBanners(page) : [];
  // Kak Servi's button shows only at a branch whose "Web" switch is on in Studio (ROB-01b); off by default. Its answers are still samples until ROB-02.
  const kakServi = page && process.env.DATABASE_URL ? await isWebEnabled(getDb(), page.tenant.id, page.entry.storeId) : false;
  return <MenuExperience banners={banners} reservationHref={reservationHref} kakServi={kakServi} />;
}
