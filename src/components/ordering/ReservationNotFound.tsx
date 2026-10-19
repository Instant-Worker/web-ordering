"use client";

import Link from "next/link";
import { ArrowLeft, CalendarX } from "lucide-react";
import { reservationCopy } from "@/lib/ordering/reservation-copy";
import { LanguageToggle } from "./OrderControls";
import { useOrder } from "./OrderProvider";

/*
 * A reservation link that matches no booking at this merchant (#419): a mistyped or cut-off token. It
 * stays in the merchant's look and offers the way back, a new booking or the menu, instead of the
 * site-wide page about QR codes, which a guest with a booking link never scanned. Nothing about any
 * other booking is shown.
 */
export function ReservationNotFound() {
  const { tenant, locale } = useOrder();
  const text = reservationCopy(locale);
  const slug = encodeURIComponent(tenant.slug);
  return (
    <div className="checkout-screen reservation-screen">
      <header className="page-header">
        <Link className="icon-button icon-button--plain" href={`/order/${slug}`} aria-label={text.backToMenu}>
          <ArrowLeft size={22} aria-hidden="true" />
        </Link>
        <h1>{text.title}</h1>
        <LanguageToggle />
      </header>
      <section className="checkout-section reservation-closed" aria-labelledby="reservation-missing-heading">
        <CalendarX size={28} aria-hidden="true" />
        <h2 id="reservation-missing-heading">{text.notFoundTitle}</h2>
        <p>{text.notFoundBody}</p>
        <Link className="primary-button" href={`/order/${slug}/reservation`}>
          {text.makeReservation}
        </Link>
        <Link className="secondary-button" href={`/order/${slug}`}>
          {text.backToMenu}
        </Link>
      </section>
    </div>
  );
}
