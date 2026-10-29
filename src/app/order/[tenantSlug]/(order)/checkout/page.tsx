import { CheckoutExperience } from "@/components/ordering/CheckoutExperience";
import { StaleTableQr } from "@/components/ordering/StaleTableQr";
import { getOrderPage } from "@/server/order/page-data";

export default async function CheckoutPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  // Checkout opened by its address on a dead table QR starts no order (#647).
  if ((await getOrderPage((await params).tenantSlug))?.staleTable) return <StaleTableQr />;
  return <CheckoutExperience />;
}
