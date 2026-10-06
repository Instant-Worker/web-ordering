import type { GuestReservation } from "./book";

/** "Rabu, 7 Oktober 2026" for a local date, without shifting the day. */
export function formatReservationDate(date: string, locale = "id-ID"): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

/** "7 Okt, 17.00" for an instant at the store. */
export function formatDeadline(iso: string, timeZone: string, locale = "id-ID"): string {
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(new Date(iso));
}

/** The WhatsApp confirmation a guest gets after booking, when a messaging provider is configured. */
export function reservationConfirmation(reservation: GuestReservation, link: string | null): string {
  const lines = [
    `Reservasi Anda di ${reservation.storeName} tercatat: ${reservation.partySize} orang, ${formatReservationDate(reservation.date)} pukul ${reservation.time}, atas nama ${reservation.guestName}.`,
  ];
  if (link) lines.push(`Lihat atau batalkan sampai ${formatDeadline(reservation.cancelUntil, reservation.timeZone)}: ${link}`);
  return lines.join("\n");
}
