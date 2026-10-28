import { StaleTableQr } from "@/components/ordering/StaleTableQr";
import { TableBillExperience } from "@/components/ordering/TableService";
import { getOrderPage } from "@/server/order/page-data";

export default async function TableBillPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  // A dead table QR gets the same sentence as the menu (#662); the bill from a WhatsApp receipt is /struk/<token>, not here.
  if ((await getOrderPage((await params).tenantSlug))?.staleTable) return <StaleTableQr />;
  return <TableBillExperience />;
}
