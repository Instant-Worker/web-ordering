import { redirect } from "next/navigation";
import { MenuExperience } from "@/components/ordering/MenuExperience";
import { getGuestBanners, getOrderPage } from "@/server/order/page-data";

export default async function MenuPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  const page = await getOrderPage(tenantSlug);
  const base = `/order/${encodeURIComponent(tenantSlug)}`;
  // The store the guest picked has closed: the plain link clears the pick and lets them choose again.
  if (page?.staleChoice) redirect(base);
  // The merchant's own link at a merchant with several stores: the guest picks a store first.
  if (page?.needsStoreChoice) redirect(`${base}/stores`);
  // Only banners running at this store now reach the browser; the layout 404s when there is no page.
  const banners = page ? await getGuestBanners(page) : [];
  return <MenuExperience banners={banners} />;
}
