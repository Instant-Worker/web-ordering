import { formatDay, formatStoreTime } from "@/lib/ordering/reservation-copy";
import type { GuestReservation } from "./book";

/** The WhatsApp confirmation a guest gets after booking, when a messaging provider is configured. */
export function reservationConfirmation(reservation: GuestReservation, link: string | null): string {
  const lines = [
    `Reservasi Anda di ${reservation.storeName} tercatat: ${reservation.partySize} orang, ${formatDay(reservation.date, "id", "long")} pukul ${reservation.time}, atas nama ${reservation.guestName}.`,
  ];
  if (link) lines.push(`Lihat atau batalkan sampai ${formatStoreTime(reservation.cancelUntil, reservation.timeZone, "id")}: ${link}`);
  return lines.join("\n");
}
