import { redirect } from "next/navigation";
import { MenuExperience } from "@/components/ordering/MenuExperience";
import { getGuestBanners, getOrderPage } from "@/server/order/page-data";

export default async function MenuPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  const page = await getOrderPage(tenantSlug);
  // The merchant's own link at a merchant with several stores: the guest picks a store first.
  if (page?.needsStoreChoice) redirect(`/order/${encodeURIComponent(tenantSlug)}/stores`);
  // Only banners running at this store now reach the browser; the layout 404s when there is no page.
  const banners = page ? await getGuestBanners(page) : [];
  return <MenuExperience banners={banners} />;
}
