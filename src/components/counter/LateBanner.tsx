"use client";

import { useState } from "react";
import { lateSummary } from "@/lib/counter/late";
import { useCounter } from "./CounterProvider";
import { IconAlert } from "./icons";
import { Sheet } from "./Sheet";
import { useBusy } from "./useBusy";
import { useNow } from "./useNow";

/*
 * Tiket dapur terlambat (KSR-04, ADR-110 keputusan 8). A kitchen ticket that is still unprinted ten minutes
 * after it was queued is never printed by the app on its own; this banner, on every screen, says how many
 * there are and for how long, and "Cetak semua yang terlambat" prints them on the cashier's word, oldest
 * first, after a question that names the number. The server counts; this only shows its count.
 */
export function LateBanner() {
  const { late, printLate, printJobs, snapshot, notify, attempt } = useCounter();
  const [asking, setAsking] = useState(false);
  const { busy, guard } = useBusy();
  const now = useNow(30_000);
  if (late.count === 0) return null;

  const summary = lateSummary(late, now);
  const perms = snapshot?.cashier.permissions ?? [];
  // The server refuses a manual claim without one of these two, so the button would only refuse.
  const canPrint = perms.includes("order.create") || perms.includes("order.kitchen");
  const wanted = new Set(late.jobIds);
  const mine = printJobs.filter((j) => (j.late || wanted.has(j.id)) && (j.status === "queued" || j.status === "failed")).length;
  const elsewhere = Math.max(0, late.count - mine);

  const run = () =>
    guard(async () => {
      const sent = await attempt(() => printLate());
      setAsking(false);
      if (sent !== undefined) notify("success", sent === 1 ? "1 tiket dikirim ke printer." : `${sent} tiket dikirim ke printer.`);
    });

  return (
    <>
      <div className="c-late-banner" role="status" data-testid="late-banner">
        <IconAlert width={28} height={28} aria-hidden="true" />
        <p>
          <strong>{summary.title}</strong>
          <small>{canPrint ? summary.detail : `${summary.detail} Minta kasir atau dapur mencetaknya.`}</small>
        </p>
        {canPrint ? (
          <button type="button" className="c-btn c-btn-late" onClick={() => setAsking(true)}>
            Cetak semua yang terlambat
          </button>
        ) : null}
      </div>
      {asking ? (
        <Sheet
          title="Cetak semua yang terlambat?"
          onClose={() => !busy && setAsking(false)}
          footer={
            <>
              <button type="button" className="c-btn c-btn-ghost" disabled={busy} onClick={() => setAsking(false)}>
                Batal
              </button>
              <button type="button" className="c-btn c-btn-late" data-autofocus disabled={busy || mine === 0} onClick={() => void run()}>
                {busy ? "Mencetak…" : mine === 0 ? "Tidak ada yang bisa dicetak di sini" : `Cetak ${mine} tiket`}
              </button>
            </>
          }
        >
          <div className="c-stack">
            <p>
              {mine === 1 ? "1 tiket dapur" : `${mine} tiket dapur`} belum tercetak lebih dari 10 menit. Tiket dicetak berurutan, dari yang paling lama. Pastikan printer menyala dan kertasnya cukup.
            </p>
            {elsewhere > 0 ? (
              <p className="c-muted">
                {elsewhere} tiket lain menunggu di perangkat lain atau di station yang belum punya perangkat. Itu tidak ikut dicetak dari sini.
              </p>
            ) : null}
            <p className="c-muted">Tiket yang sudah dicetak dari perangkat lain dilewati.</p>
          </div>
        </Sheet>
      ) : null}
    </>
  );
}
