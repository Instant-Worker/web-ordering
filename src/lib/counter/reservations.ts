/*
 * Reservations as Servana Counter reads them from `GET reservations` (ADR-046). Dates arrive as JSON
 * strings. The phone is masked by the server.
 */

export type ReservationStatus = "booked" | "arrived" | "no_show" | "cancelled";

export interface ReservationRow {
  id: string;
  date: string;
  time: string;
  endTime: string;
  startsAt: string;
  partySize: number;
  guestName: string;
  phoneMasked: string;
  table: { id: string; code: string } | null;
  status: ReservationStatus;
  cancelledBy: "guest" | "staff" | null;
  createdAt: string;
}

export interface ReservationList {
  enabled: boolean;
  date: string;
  today: ReservationRow[];
  upcoming: ReservationRow[];
}

export const RESERVATION_STATUS: Record<ReservationStatus, { label: string; tone: "ok" | "warn" | "bad" | "" }> = {
  booked: { label: "Terpesan", tone: "warn" },
  arrived: { label: "Datang", tone: "ok" },
  no_show: { label: "Tidak datang", tone: "bad" },
  cancelled: { label: "Dibatalkan", tone: "bad" },
};

/**
 * What changed since the last look: bookings that are new, and bookings a guest cancelled. The first
 * look only learns what is there, so opening the app does not announce every booking of the day.
 */
export function reservationChanges(
  known: ReadonlyMap<string, ReservationStatus> | null,
  rows: readonly ReservationRow[],
): { known: Map<string, ReservationStatus>; added: ReservationRow[]; cancelled: ReservationRow[] } {
  const next = new Map(rows.map((row) => [row.id, row.status] as const));
  if (!known) return { known: next, added: [], cancelled: [] };
  return {
    known: next,
    added: rows.filter((row) => !known.has(row.id) && row.status === "booked"),
    cancelled: rows.filter((row) => known.get(row.id) === "booked" && row.status === "cancelled" && row.cancelledBy === "guest"),
  };
}

/** The notice a new or cancelled booking shows on the till. */
export function reservationNotice(change: { added: ReservationRow[]; cancelled: ReservationRow[] }, today: string): string | null {
  const when = (row: ReservationRow) => (row.date === today ? row.time : `${row.date.slice(8, 10)}/${row.date.slice(5, 7)} ${row.time}`);
  if (change.added.length === 1) {
    const row = change.added[0];
    return `Reservasi baru: ${when(row)} · ${row.partySize} orang · ${row.guestName}.`;
  }
  if (change.added.length > 1) return `${change.added.length} reservasi baru.`;
  if (change.cancelled.length === 1) {
    const row = change.cancelled[0];
    return `Tamu membatalkan reservasi ${when(row)} · ${row.guestName}.`;
  }
  if (change.cancelled.length > 1) return `${change.cancelled.length} reservasi dibatalkan tamu.`;
  return null;
}
