import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { QueueDisplay } from "@/components/ordering/QueueDisplay";
import { getDb } from "@/server/db/client";
import { findQueueStore, loadQueue } from "@/server/order/queue";
import "../../../../queue-display.css";

// TEMPORARY (ADR-099): this address has no token. 13c replaces it with the paired device's token before production use; Studio links to it only after that.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Antrean", robots: { index: false, follow: false } };

export default async function QueuePage({ params }: { params: Promise<{ tenantSlug: string; storeCode: string }> }) {
  const { tenantSlug, storeCode } = await params;
  if (!process.env.DATABASE_URL) notFound();
  const db = getDb();
  const store = await findQueueStore(db, tenantSlug, storeCode);
  if (!store) notFound();
  const now = new Date();
  return <QueueDisplay dataUrl={`/order/${tenantSlug}/antrean/${storeCode}/data`} initial={await loadQueue(db, store.merchant_id, store.store_id, store.timezone, now)} initialAt={now.toISOString()} timeZone={store.timezone} />;
}
