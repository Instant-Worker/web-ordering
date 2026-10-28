import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BillReceiptView, CounterReceiptView } from "@/components/ordering/OrderSuccessExperience";
import { getDb } from "@/server/db/client";
import { getReceipt } from "@/server/receipts/read";
import type { PlacedOrder } from "@/types/ordering";

export const dynamic = "force-dynamic";

// The address is the receipt's key (#402): never send it on as a referrer, never index it.
export const metadata: Metadata = { referrer: "no-referrer", robots: { index: false, follow: false } };

/** A digital receipt behind the random token in its WhatsApp message: an order's (R-ORD-7-02) or a table bill's (#598). */
export default async function ReceiptPage({ params }: { params: Promise<{ tenantSlug: string; token: string }> }) {
  const { tenantSlug, token } = await params;
  if (!process.env.DATABASE_URL) notFound();
  const receipt = await getReceipt(getDb(), tenantSlug, token);
  if (!receipt) notFound();
  if (receipt.kind === "bill") {
    const { bill, tableCode, payments, paidAt, storeName, timeZone, phoneMasked } = receipt;
    return <BillReceiptView bill={bill} tableCode={tableCode} payments={payments} paidAt={paidAt} storeName={storeName} timeZone={timeZone} phoneMasked={phoneMasked} />;
  }
  // The same shape the status page reads from its JSON route.
  const order = JSON.parse(JSON.stringify(receipt.order)) as PlacedOrder;
  return <CounterReceiptView order={order} storeName={receipt.storeName} timeZone={receipt.timeZone} phoneMasked={receipt.phoneMasked} />;
}
