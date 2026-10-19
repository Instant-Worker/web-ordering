import { ReservationNotFound } from "@/components/ordering/ReservationNotFound";

/** A reservation link with no booking behind it, answered inside the merchant's page with a 404 (#419). */
export default function ReservationTicketNotFound() {
  return <ReservationNotFound />;
}
