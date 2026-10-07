import { describe, expect, it } from "vitest";
import { reservationChanges, reservationNotice, type ReservationRow } from "@/lib/counter/reservations";

const row = (id: string, over: Partial<ReservationRow> = {}): ReservationRow => ({
  id,
  date: "2026-10-06",
  time: "18:00",
  endTime: "19:30",
  startsAt: "2026-10-06T11:00:00.000Z",
  partySize: 2,
  guestName: "Sari",
  phoneMasked: "+62 812-****-789",
  table: null,
  status: "booked",
  cancelledBy: null,
  ...over,
  createdAt: "2026-10-06T08:00:00.000Z",
});

describe("Counter reservation notices", () => {
  it("only learns on the first look", () => {
    const change = reservationChanges(null, [row("a"), row("b")]);
    expect(change.added).toEqual([]);
    expect(change.cancelled).toEqual([]);
    expect([...change.known.entries()]).toEqual([
      ["a", "booked"],
      ["b", "booked"],
    ]);
    expect(reservationNotice(change, "2026-10-06")).toBeNull();
  });

  it("announces one new booking with its time, party and name", () => {
    const known = reservationChanges(null, [row("a")]).known;
    const change = reservationChanges(known, [row("a"), row("b", { time: "19:00", partySize: 4, guestName: "Budi" })]);
    expect(change.added.map((r) => r.id)).toEqual(["b"]);
    expect(reservationNotice(change, "2026-10-06")).toBe("Reservasi baru: 19:00 · 4 orang · Budi.");
  });

  it("writes the date for a booking on another day, and counts several", () => {
    const later = row("b", { date: "2026-10-09" });
    expect(reservationNotice({ added: [later], cancelled: [] }, "2026-10-06")).toBe("Reservasi baru: 09/10 18:00 · 2 orang · Sari.");
    expect(reservationNotice({ added: [later, row("c")], cancelled: [] }, "2026-10-06")).toBe("2 reservasi baru.");
  });

  it("announces a guest's cancellation but not the staff's, nor a mark", () => {
    const known = reservationChanges(null, [row("a"), row("b"), row("c")]).known;
    const change = reservationChanges(known, [
      row("a", { status: "cancelled", cancelledBy: "guest" }),
      row("b", { status: "cancelled", cancelledBy: "staff" }),
      row("c", { status: "arrived" }),
    ]);
    expect(change.added).toEqual([]);
    expect(change.cancelled.map((r) => r.id)).toEqual(["a"]);
    expect(reservationNotice(change, "2026-10-06")).toBe("Tamu membatalkan reservasi 18:00 · Sari.");
  });

  it("does not announce a booking that is already cancelled when first seen", () => {
    const known = reservationChanges(null, []).known;
    const change = reservationChanges(known, [row("a", { status: "cancelled", cancelledBy: "guest" })]);
    expect(reservationNotice(change, "2026-10-06")).toBeNull();
  });
});
