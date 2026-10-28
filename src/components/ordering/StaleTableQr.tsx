"use client";

import { QrCode } from "lucide-react";
import { LanguageToggle } from "./OrderControls";
import { useOrder } from "./OrderProvider";

/*
 * A table QR that no longer resolves (#647). The guest is not moved to the store's plain link, which would
 * let them order without a table; they are told to ask the cashier for a new QR. No menu, cart or checkout
 * behind it: the server refuses the order on this entry as well (`findEntry`).
 */
export function StaleTableQr() {
  const { tenant, copy } = useOrder();
  return (
    <div className="checkout-screen">
      <header className="page-header">
        <span aria-hidden="true" />
        <h1>{tenant.name}</h1>
        <LanguageToggle />
      </header>
      <section className="checkout-section reservation-closed" role="alert" aria-labelledby="stale-table-heading">
        <QrCode size={28} aria-hidden="true" />
        <h2 id="stale-table-heading">{copy.orderError.table_unavailable}</h2>
      </section>
    </div>
  );
}
