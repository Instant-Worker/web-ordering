"use client";

import { useEffect, useState } from "react";
import { brandVars } from "@/lib/counter/brand";
import { listenForDisplayState, type DisplayState } from "@/lib/counter/customer-display";
import { rupiah } from "./format";

/**
 * What the guest sees on the second screen of the till (KSR-08): the cart as it grows, the total, a
 * thank-you. It holds no session and calls no API; it draws what the cashier's screen sends.
 * Text is large and the page never scrolls the total away: the lines scroll, the total stays.
 */
export function CustomerDisplay() {
  const [state, setState] = useState<DisplayState | null>(null);

  useEffect(() => listenForDisplayState(setState), []);

  const brand = state?.brand;
  return (
    <main className="counter c-display" style={brand ? brandVars(brand) : undefined} data-phase={state?.phase ?? "waiting"}>
      <header className="c-display-head">
        {brand?.markUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={brand.markUrl} alt="" className="c-display-mark" />
        ) : null}
        <p className="c-display-name">{brand?.name ?? "Servana Kasir"}</p>
      </header>

      {state?.phase === "cart" ? (
        <section className="c-display-cart" aria-label="Pesanan Anda">
          <ul className="c-display-lines">
            {state.lines.map((line, i) => (
              <li key={i}>
                <span className="c-display-qty">{line.qty}×</span>
                <span className="c-display-item">
                  {line.name}
                  {line.options ? <small>{line.options}</small> : null}
                </span>
                <span className="c-display-price">{rupiah(line.total)}</span>
              </li>
            ))}
          </ul>
          <dl className="c-display-foot">
            {state.rows.map((row, i) => (
              <div key={i}>
                <dt>{row.label}</dt>
                <dd>{rupiah(row.amount)}</dd>
              </div>
            ))}
            <div className="c-display-grand">
              <dt>Total</dt>
              <dd aria-live="polite">{rupiah(state.grandTotal)}</dd>
            </div>
          </dl>
        </section>
      ) : state?.phase === "thanks" ? (
        <section className="c-display-center" aria-live="polite">
          <h1>Terima kasih</h1>
          <p>Pembayaran {rupiah(state.grandTotal)} sudah kami terima.</p>
        </section>
      ) : (
        <section className="c-display-center">
          <h1>Selamat datang</h1>
          <p>Pesanan Anda akan tampil di sini.</p>
        </section>
      )}
    </main>
  );
}
