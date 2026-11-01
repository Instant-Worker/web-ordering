import { CartExperience } from "@/components/ordering/CartExperience";
import { StaleTableQr } from "@/components/ordering/StaleTableQr";
import { getOrderPage } from "@/server/order/page-data";

export default async function CartPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  // A cart opened by its address on a dead table QR starts no order (#647).
  if ((await getOrderPage((await params).tenantSlug))?.staleTable) return <StaleTableQr />;
  return <CartExperience />;
}
