"use client";

import Link from "next/link";
import { useState } from "react";
import { AlertCircle, ArrowLeft, CalendarCheck, Copy } from "lucide-react";
import { formatDay, formatStoreTime, reservationCopy } from "@/lib/ordering/reservation-copy";
import type { GuestReservation } from "@/server/reservations/book";
import { LanguageToggle } from "./OrderControls";
import { useOrder } from "./OrderProvider";

/**
 * The guest's reservation behind their cancel link: what they booked, its state, the link to keep, and
 * cancelling until the deadline promised at booking. The phone number only ever arrives masked.
 */
export function ReservationTicket({ reservation: initial, token, fresh }: { reservation: GuestReservation; token: string; fresh: boolean }) {
  const { tenant, locale } = useOrder();
  const text = reservationCopy(locale);
  const [reservation, setReservation] = useState(initial);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const slug = encodeURIComponent(tenant.slug);
  const menuHref = `/order/${slug}?store=${encodeURIComponent(reservation.storeCode)}`;
  const linkPath = `/order/${slug}/reservation/${token}`;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${linkPath}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard refused (an older browser or no permission): the address bar still holds the link.
    }
  };

  const cancel = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`${linkPath}/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const body = (await response.json().catch(() => null)) as { reservation?: GuestReservation; error?: { code?: string } } | null;
      if (response.ok && body?.reservation) {
        setReservation(body.reservation);
        setConfirming(false);
      } else {
        setError(text.cancelErrors[body?.error?.code ?? "other"] ?? text.cancelErrors.other);
      }
    } catch {
      setError(text.cancelErrors.other);
    }
    setBusy(false);
  };

  const rows: [string, string][] = [
    [text.store, reservation.storeName],
    [text.date, formatDay(reservation.date, locale, "long")],
    [text.time, `${reservation.time}–${reservation.endTime}`],
    [text.party, text.people(reservation.partySize)],
    [text.name, reservation.guestName],
    [text.phone, reservation.phoneMasked],
    ...(reservation.tableCode ? ([[text.table, reservation.tableCode]] as [string, string][]) : []),
  ];

  return (
    <div className="checkout-screen reservation-screen">
      <header className="page-header">
        <Link className="icon-button icon-button--plain" href={menuHref} aria-label={text.backToMenu}>
          <ArrowLeft size={22} aria-hidden="true" />
        </Link>
        <h1>{text.ticketTitle}</h1>
        <LanguageToggle />
      </header>

      {fresh && reservation.status === "booked" ? (
        <section className="checkout-section reservation-banner" role="status">
          <CalendarCheck size={26} aria-hidden="true" />
          <div>
            <h2>{text.bookedTitle}</h2>
            <p>{text.bookedBody}</p>
          </div>
        </section>
      ) : null}

      <section className="checkout-section reservation-ticket" aria-labelledby="reservation-ticket-heading">
        <div className="reservation-ticket__head">
          <h2 id="reservation-ticket-heading">
            {reservation.time} · {text.people(reservation.partySize)}
          </h2>
          <span className={`reservation-status reservation-status--${reservation.status}`}>{text.status[reservation.status]}</span>
        </div>
        <dl className="reservation-ticket__rows">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <button type="button" className="secondary-button reservation-copy" onClick={() => void copyLink()}>
          <Copy size={17} aria-hidden="true" />
          {text.copyLink}
        </button>
        <p className="reservation-hint" aria-live="polite">
          {copied ? text.copied : ""}
        </p>
      </section>

      <section className="checkout-section" aria-live="polite">
        {reservation.status === "cancelled" ? (
          <p className="checkout-caption">{text.cancelled}</p>
        ) : reservation.status !== "booked" ? null : reservation.canCancel ? (
          <>
            <p className="reservation-hint">{text.cancelUntil(formatStoreTime(reservation.cancelUntil, reservation.timeZone, locale))}</p>
            {confirming ? (
              <div className="reservation-actions">
                <button type="button" className="secondary-button" onClick={() => setConfirming(false)} disabled={busy}>
                  {text.keep}
                </button>
                <button type="button" className="primary-button reservation-danger" onClick={() => void cancel()} disabled={busy} aria-busy={busy}>
                  {busy ? text.cancelling : text.confirmCancel}
                </button>
              </div>
            ) : (
              <button type="button" className="secondary-button reservation-cancel" onClick={() => setConfirming(true)}>
                {text.cancel}
              </button>
            )}
          </>
        ) : (
          <p className="checkout-caption">{text.cancelClosed}</p>
        )}
        {error ? (
          <p className="checkout-alert" role="alert">
            <AlertCircle size={17} aria-hidden="true" />
            {error}
          </p>
        ) : null}
        <Link className="reservation-again" href={`/order/${slug}/reservation?store=${encodeURIComponent(reservation.storeCode)}`}>
          {text.newReservation}
        </Link>
      </section>
    </div>
  );
}
