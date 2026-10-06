"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { ServingLoader } from "@/components/motion/ServingLoader";
import { RESERVATION_STATUS, type ReservationRow } from "@/lib/counter/reservations";
import { useCounter } from "./CounterProvider";
import { StatusTag } from "./OrdersScreen";
import { useBusy } from "./useBusy";

/*
 * The store's reservations (ADR-046): today's in every state, and the bookings of the next days. Staff
 * mark a guest arrived, or no-show once the booking has started (the server applies the same rule).
 * The list follows the live topic, so a guest booking or cancelling shows here within a second.
 */

const dayLabel = (date: string) =>
  new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

/** Re-renders every minute, so "no-show" becomes available when a booking starts. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

export function ReservationsScreen() {
  const { reservations, reloadAll } = useCounter();
  const [view, setView] = useState<"today" | "upcoming">("today");
  const now = useMinute();

  if (!reservations) {
    return (
      <div className="c-boot" aria-live="polite">
        <ServingLoader scene="bowl" label="Memuat reservasi…" />
      </div>
    );
  }
  const booked = reservations.today.filter((r) => r.status === "booked");
  const guests = booked.reduce((sum, r) => sum + r.partySize, 0);
  const rows = view === "today" ? reservations.today : reservations.upcoming;

  return (
    <div className="c-page">
      <div className="c-toolbar">
        <div className="c-segment" role="group" aria-label="Tampilkan">
          <button type="button" aria-pressed={view === "today"} onClick={() => setView("today")}>
            Hari ini
          </button>
          <button type="button" aria-pressed={view === "upcoming"} onClick={() => setView("upcoming")}>
            7 hari ke depan
          </button>
        </div>
        <button type="button" className="c-btn c-btn-ghost" onClick={() => void reloadAll()}>
          Muat ulang
        </button>
      </div>
      {reservations.enabled ? null : (
        <p className="c-reservation-note" role="status">
          Reservasi online sedang tidak aktif di Servana Studio. Reservasi yang sudah masuk tetap tampil di sini.
        </p>
      )}
      {view === "today" && reservations.today.length ? (
        <p className="c-reservation-summary">
          {dayLabel(reservations.date)} · {booked.length} reservasi ({guests} orang) belum datang
        </p>
      ) : null}
      {rows.length === 0 ? (
        <p className="c-empty">{view === "today" ? "Belum ada reservasi hari ini." : "Belum ada reservasi untuk 7 hari ke depan."}</p>
      ) : (
        <ul className="c-rows">
          {rows.map((row, index) => (
            <ReservationItem key={row.id} row={row} index={index} showDate={view === "upcoming"} now={now} />
          ))}
        </ul>
      )}
    </div>
  );
}

function ReservationItem({ row, index, showDate, now }: { row: ReservationRow; index: number; showDate: boolean; now: number }) {
  const { markReservation, snapshot } = useCounter();
  const { busy, guard } = useBusy();
  const canMark = snapshot?.cashier.permissions.includes("table.manage") ?? false;
  const started = now >= new Date(row.startsAt).getTime();
  const mark = (outcome: "arrived" | "no_show") => void guard(() => markReservation(row.id, outcome));

  return (
    <li style={{ "--i": index } as CSSProperties}>
      <div className={`c-row c-reservation${row.status === "cancelled" ? " c-reservation-cancelled" : ""}`}>
        <span className="c-reservation-time">
          <strong>{row.time}</strong>
          <span>s.d. {row.endTime}</span>
        </span>
        <span className="c-row-main">
          <strong>
            {row.guestName} · {row.partySize} orang
            {row.table ? ` · Meja ${row.table.code}` : ""}
          </strong>
          <span>
            {showDate ? `${dayLabel(row.date)} · ` : ""}
            {row.phoneMasked}
            {row.status === "cancelled" ? (row.cancelledBy === "guest" ? " · dibatalkan tamu" : " · dibatalkan toko") : ""}
          </span>
        </span>
        <span className="c-row-side">
          <StatusTag map={RESERVATION_STATUS} value={row.status} />
          {row.status === "booked" && canMark && !showDate ? (
            <span className="c-reservation-actions">
              <button type="button" className="c-btn c-btn-primary" disabled={busy} onClick={() => mark("arrived")}>
                Datang
              </button>
              <button
                type="button"
                className="c-btn c-btn-ghost"
                disabled={busy || !started}
                title={started ? undefined : `Bisa ditandai setelah ${row.time}`}
                onClick={() => mark("no_show")}
              >
                Tidak datang
              </button>
            </span>
          ) : null}
        </span>
      </div>
    </li>
  );
}
