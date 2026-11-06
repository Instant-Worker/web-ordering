import type { Metadata } from "next";
import { headers } from "next/headers";
import { QueueDisplay, QueueUnpaired } from "@/components/ordering/QueueDisplay";
import { getDb } from "@/server/db/client";
import { clientIp } from "@/server/http/client-ip";
import { loadQueue } from "@/server/order/queue";
import { openQueueScreen } from "@/server/order/queue-screens";
import "../../../../queue-display.css";

// A queue screen shows a store's queue only with a paired screen's token in the link (`?k=`, ADR-104). Without one, or with a
// wrong or revoked one, the page says how to pair and holds no data. The link is never sent on as a referrer.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Antrean", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function QueuePage({ params, searchParams }: { params: Promise<{ tenantSlug: string; storeCode: string }>; searchParams: Promise<{ k?: string | string[] }> }) {
  const { tenantSlug, storeCode } = await params;
  const { k } = await searchParams;
  const token = typeof k === "string" ? k : null;
  if (!process.env.DATABASE_URL || !token) return <QueueUnpaired />;
  const db = getDb();
  const h = await headers();
  const opened = await openQueueScreen(db, clientIp((name) => h.get(name)) ?? "unknown", tenantSlug, storeCode, token);
  if (opened.status !== "ok") return <QueueUnpaired />;
  const { store } = opened;
  const now = new Date();
  return (
    <QueueDisplay
      dataUrl={`/order/${encodeURIComponent(tenantSlug)}/antrean/${encodeURIComponent(storeCode)}/data?k=${encodeURIComponent(token)}`}
      initial={await loadQueue(db, store.merchant_id, store.store_id, store.timezone, now)}
      initialAt={now.toISOString()}
      timeZone={store.timezone}
    />
  );
}
