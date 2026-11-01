import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ReservationTicket } from "@/components/ordering/ReservationTicket";
import { getDb } from "@/server/db/client";
import { reservationByToken } from "@/server/reservations/book";

export const dynamic = "force-dynamic";

// The address is the guest's cancel link: never send it on as a referrer, never index it.
export const metadata: Metadata = { referrer: "no-referrer", robots: { index: false, follow: false } };

export default async function ReservationTicketPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string; token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tenantSlug, token } = await params;
  const query = await searchParams;
  if (!process.env.DATABASE_URL) notFound();
  const reservation = await reservationByToken(getDb(), tenantSlug, token);
  if (!reservation) notFound();
  return <ReservationTicket reservation={reservation} token={token} fresh={query.new === "1"} />;
}
