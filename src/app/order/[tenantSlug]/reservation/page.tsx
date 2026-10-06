import { notFound, redirect } from "next/navigation";
import { ReservationExperience } from "@/components/ordering/ReservationExperience";
import { getDb } from "@/server/db/client";
import { getOrderPage } from "@/server/order/page-data";
import { reservationPage } from "@/server/reservations/book";

export const dynamic = "force-dynamic";

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : null);

/**
 * Booking a table at one store: `?store=` names it (the link Studio hands out), otherwise the store the
 * guest is ordering from. `date` and `party` choose what the times are shown for.
 */
export default async function ReservationPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tenantSlug } = await params;
  const query = await searchParams;
  const page = await getOrderPage(tenantSlug);
  if (!page || !process.env.DATABASE_URL) notFound();
  const storeCode = one(query.store) ?? (page.needsStoreChoice || page.staleChoice ? null : page.entry.storeCode);
  if (!storeCode) redirect(`/order/${encodeURIComponent(tenantSlug)}/stores`);
  const data = await reservationPage(getDb(), tenantSlug, storeCode, { date: one(query.date), party: one(query.party) });
  if (!data) notFound();
  return <ReservationExperience data={data} />;
}
