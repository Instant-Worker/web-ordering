import { notFound, redirect } from "next/navigation";
import { WelcomeScreen } from "@/components/ordering/WelcomeScreen";
import { getOrderPage } from "@/server/order/page-data";

/** The welcome page, for links whose store opens it first in Studio; any other visit goes to the menu. */
export default async function WelcomePage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  const page = await getOrderPage(tenantSlug);
  if (!page) notFound();
  if (page.landing !== "welcome") redirect(`/order/${encodeURIComponent(tenantSlug)}/menu`);
  return <WelcomeScreen chooseStore={page.needsStoreChoice} />;
}
