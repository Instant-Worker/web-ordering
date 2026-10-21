import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CounterReceiptView } from "@/components/ordering/OrderSuccessExperience";
import { getDb } from "@/server/db/client";
import { getCounterReceipt } from "@/server/receipts/read";
import type { PlacedOrder } from "@/types/ordering";

export const dynamic = "force-dynamic";

// The address is the receipt's key (#402): never send it on as a referrer, never index it.
export const metadata: Metadata = { referrer: "no-referrer", robots: { index: false, follow: false } };

/** A Counter order's digital receipt, behind the random token in its WhatsApp message (R-ORD-7-02). */
export default async function CounterReceiptPage({ params }: { params: Promise<{ tenantSlug: string; token: string }> }) {
  const { tenantSlug, token } = await params;
  if (!process.env.DATABASE_URL) notFound();
  const receipt = await getCounterReceipt(getDb(), tenantSlug, token);
  if (!receipt) notFound();
  // The same shape the status page reads from its JSON route.
  const order = JSON.parse(JSON.stringify(receipt.order)) as PlacedOrder;
  return <CounterReceiptView order={order} storeName={receipt.storeName} timeZone={receipt.timeZone} phoneMasked={receipt.phoneMasked} />;
}
