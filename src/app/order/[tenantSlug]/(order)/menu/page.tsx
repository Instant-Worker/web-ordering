import { redirect } from "next/navigation";
import { StaleTableQr } from "@/components/ordering/StaleTableQr";
import { MenuExperience } from "@/components/ordering/MenuExperience";
import { getDb } from "@/server/db/client";
import { splitActive } from "@/server/robot/arms";
import { getRobotSettings, isWebEnabled, kakServiPersona } from "@/server/robot/settings";
import { getGuestBanners, getOrderPage } from "@/server/order/page-data";
import { storeTakesReservations } from "@/server/reservations/book";

async function kakServiMode(merchantId: string, storeId: string): Promise<boolean | "split"> {
  const db = getDb();
  if (!(await isWebEnabled(db, merchantId, storeId))) return false;
  const settings = await getRobotSettings(db, merchantId);
  return splitActive(settings.offerLevel, settings.arms) ? "split" : true;
}

export default async function MenuPage({ params, searchParams }: { params: Promise<{ tenantSlug: string }>; searchParams?: Promise<{ chat?: string | string[] }> }) {
  const { tenantSlug } = await params;
  // A link from WhatsApp (?chat=1) keeps its ask through the store picker.
  const chat = (await searchParams)?.chat === "1";
  const page = await getOrderPage(tenantSlug);
  const base = `/order/${encodeURIComponent(tenantSlug)}`;
  // A table QR that no longer works says so; the plain link would let the guest order without a table (#647).
  if (page?.staleTable) return <StaleTableQr />;
  // The store the guest picked has closed: the plain link clears the pick and lets them choose again.
  if (page?.staleChoice) redirect(base);
  // The merchant's own link at a merchant with several stores: the guest picks a store first.
  if (page?.needsStoreChoice) redirect(`${base}/stores${chat ? "?chat=1" : ""}`);
  const reservable = page && process.env.DATABASE_URL ? await storeTakesReservations(getDb(), page.tenant.id, page.entry.storeId) : false;
  const reservationHref = reservable && page ? `${base}/reservation?store=${encodeURIComponent(page.entry.storeCode)}` : null;
  // Only banners running at this store now reach the browser; the layout 404s when there is no page.
  const banners = page ? await getGuestBanners(page) : [];
  // Kak Servi's button shows only at a branch whose Studio switch is on (ROB-01b); it is off by default.
  // With a random split in force (ROB-06a) the button waits for the guest's arm, and control never sees it.
  const kakServi = page && process.env.DATABASE_URL ? await kakServiMode(page.tenant.id, page.entry.storeId) : false;
  // The name and picture the merchant set in the Karakter tab; read only where the button shows.
  const persona = page && kakServi ? await kakServiPersona(getDb(), page.tenant.id) : undefined;
  return <MenuExperience banners={banners} reservationHref={reservationHref} kakServi={kakServi} persona={persona} />;
}
