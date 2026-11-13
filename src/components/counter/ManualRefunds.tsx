"use client";

import { useState } from "react";
import { ServingLoader } from "@/components/motion/ServingLoader";
import type { ManualRefundView } from "@/lib/counter/types";
import { useCounter } from "./CounterProvider";
import { pickupOf, rupiah } from "./format";
import { Sheet } from "./Sheet";
import { useResource } from "./useResource";

/*
 * Refund manual (PAY-09): money a gateway or EDC cannot send back by itself (a QRIS paid late or twice).
 * The cashier returns it to the guest, then taps "Tandai sudah dikembalikan" once. Only for those who hold
 * `payment.config`; the server refuses anyone else and a second tap changes nothing.
 */
export function ManualRefunds() {
  const { data, reload } = useResource<ManualRefundView[]>("refunds/pending");
  const { client, attempt, snapshot } = useCounter();
  const [open, setOpen] = useState<ManualRefundView | null>(null);
  const [busy, setBusy] = useState(false);
  const tz = snapshot?.store.timezone ?? "Asia/Jakarta";
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(
    new Date(),
  );

  if (!data)
    return <ServingLoader scene="cloche" size="md" label="Memuat refund…" />;

  async function done(refund: ManualRefundView) {
    setBusy(true);
    try {
      const ok = await attempt(() =>
        client.send("POST", `refunds/${refund.id}/done`, {}),
      );
      if (ok !== undefined) {
        setOpen(null);
        reload();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="c-stack">
      <p className="c-muted">Kembalikan dana ke tamu lalu tandai di sini.</p>
      {data.length === 0 ? (
        <section className="c-card c-empty" aria-live="polite">
          <h2>Tidak ada refund yang menunggu</h2>
        </section>
      ) : (
        <ul className="c-rows">
          {data.map((refund) => (
            <li key={refund.id} className="c-card">
              <h3>
                {refund.orderNo} <span>{rupiah(refund.amount)}</span>
              </h3>
              <p className="c-muted">
                {refund.method} · {pickupOf(refund.createdAt, tz, today)}
              </p>
              <p>{refund.reason}</p>
              <button
                type="button"
                className="c-btn"
                onClick={() => setOpen(refund)}
                aria-label={`Tandai sudah dikembalikan: pesanan ${refund.orderNo}, ${rupiah(refund.amount)}`}
              >
                Tandai sudah dikembalikan
              </button>
            </li>
          ))}
        </ul>
      )}
      {open ? (
        <Sheet
          title="Tandai sudah dikembalikan?"
          onClose={() => setOpen(null)}
          footer={
            <>
              <button
                type="button"
                className="c-btn c-btn-primary"
                disabled={busy}
                onClick={() => void done(open)}
              >
                Ya, sudah dikembalikan
              </button>
              <button
                type="button"
                className="c-btn"
                disabled={busy}
                onClick={() => setOpen(null)}
              >
                Belum
              </button>
            </>
          }
        >
          <p>
            Pastikan {rupiah(open.amount)} untuk pesanan {open.orderNo} sudah
            dikembalikan ke tamu. Tidak bisa dibatalkan. Tercatat atas nama{" "}
            {snapshot?.cashier.name ?? "Anda"}.
          </p>
        </Sheet>
      ) : null}
    </div>
  );
}
