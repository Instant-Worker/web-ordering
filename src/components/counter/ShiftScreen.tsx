"use client";

import { ServingSpinner } from "@/components/motion/ServingLoader";
import { useRef, useState, type FormEvent } from "react";
import type { ShiftSummary } from "@/lib/counter/types";
import { useCounter } from "./CounterProvider";
import { DayCloseButton } from "./DayClose";
import { OpenShiftScreen } from "./Gates";
import { parseRupiah, rupiah, timeOf } from "./format";

/*
 * The cashier's shift: cash expected in the drawer, sales per payment method, cash in and out during
 * the shift, and closing it with the counted cash. Each form keeps its command id until the server
 * answers, so a retry after a lost answer is the same command.
 */

export function ShiftScreen() {
  const { snapshot } = useCounter();
  const shift = snapshot?.shift ?? null;
  if (!shift) return <OpenShiftScreen />;
  const tz = snapshot?.store.timezone ?? "Asia/Jakarta";
  const canManage = snapshot?.cashier.permissions.includes("shift.manage") ?? false;

  return (
    <div className="c-page c-page-split">
      <section className="c-card" aria-labelledby="shift-title">
        <h2 id="shift-title">Shift sejak {timeOf(shift.openedAt, tz)}</h2>
        <dl className="c-totals c-totals-plain">
          <div>
            <dt>Kas awal</dt>
            <dd>{rupiah(shift.openingCash)}</dd>
          </div>
          <div>
            <dt>Tunai diterima</dt>
            <dd>{rupiah(shift.cashSales)}</dd>
          </div>
          <div>
            <dt>Kas masuk</dt>
            <dd>{rupiah(shift.cashIn)}</dd>
          </div>
          <div>
            <dt>Kas keluar</dt>
            <dd>−{rupiah(shift.cashOut)}</dd>
          </div>
          {shift.cashRefunds ? (
            <div>
              <dt>Uang dikembalikan (tunai)</dt>
              <dd>−{rupiah(shift.cashRefunds)}</dd>
            </div>
          ) : null}
          <div className="c-grand">
            <dt>Seharusnya di laci</dt>
            <dd>{rupiah(shift.expectedCash)}</dd>
          </div>
        </dl>
        <h3>Penjualan</h3>
        <dl className="c-totals c-totals-plain">
          <div>
            <dt>Pesanan</dt>
            <dd>{shift.orderCount}</dd>
          </div>
          {shift.cancelledOrderCount ? (
            <div>
              <dt>Dibatalkan</dt>
              <dd>{shift.cancelledOrderCount}</dd>
            </div>
          ) : null}
          <div>
            {/* Net: cancelled orders left out, each order at its total after voids (QA round 1). */}
            <dt>Penjualan bersih</dt>
            <dd>{rupiah(shift.salesTotal)}</dd>
          </div>
        </dl>
        {shift.payments.length ? (
          <>
            <h3>Pembayaran diterima</h3>
            <dl className="c-totals c-totals-plain">
              {shift.payments.map((p) => (
                <ShiftPaymentRows key={p.method} payment={p} />
              ))}
            </dl>
          </>
        ) : null}
        <DayCloseButton />
      </section>
      {canManage ? (
        <div className="c-stack">
          <CashMovement />
          <CloseShift shift={shift} />
        </div>
      ) : (
        <p className="c-muted">Hanya supervisor yang bisa mencatat kas dan menutup shift.</p>
      )}
    </div>
  );
}

/** One method: what its payments took, and, when money went back on them, how much and what is left. */
function ShiftPaymentRows({ payment: p }: { payment: ShiftSummary["payments"][number] }) {
  return (
    <>
      <div>
        <dt>
          {p.name} ({p.count})
        </dt>
        <dd>{rupiah(p.amount)}</dd>
      </div>
      {p.refunded ? (
        <>
          <div>
            <dt>{p.name} dikembalikan</dt>
            <dd>−{rupiah(p.refunded)}</dd>
          </div>
          <div>
            <dt>{p.name} bersih</dt>
            <dd>{rupiah(p.amount - p.refunded)}</dd>
          </div>
        </>
      ) : null}
    </>
  );
}

function CashMovement() {
  const { client, attempt, notify, refresh } = useCounter();
  const [type, setType] = useState<"cash_in" | "cash_out">("cash_out");
  const [text, setText] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const command = useRef<{ id: string; key: string; signature: string } | null>(null);
  const amount = parseRupiah(text);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!amount || !reason.trim()) return;
    const signature = `${type}:${amount}:${reason.trim()}`;
    if (command.current?.signature !== signature) command.current = { id: client.newId(), key: client.newId(), signature };
    const c = command.current;
    setBusy(true);
    const done = await attempt(() => client.send("POST", "cash-movements", { id: c.id, type, amount, reason: reason.trim() }, c.key));
    setBusy(false);
    if (!done) return;
    command.current = null;
    notify("success", `${type === "cash_in" ? "Kas masuk" : "Kas keluar"} ${rupiah(amount)} dicatat.`);
    setText("");
    setReason("");
    await refresh().catch(() => undefined);
  }

  return (
    <form className="c-card c-form" onSubmit={submit}>
      <h2>Kas masuk atau keluar</h2>
      <div className="c-segment" role="group" aria-label="Jenis">
        <button type="button" aria-pressed={type === "cash_out"} onClick={() => setType("cash_out")}>
          Kas keluar
        </button>
        <button type="button" aria-pressed={type === "cash_in"} onClick={() => setType("cash_in")}>
          Kas masuk
        </button>
      </div>
      <label className="c-field">
        <span>Jumlah</span>
        <input className="c-input" inputMode="numeric" value={amount ? rupiah(amount) : ""} placeholder="Rp 0" onChange={(e) => setText(e.target.value)} />
      </label>
      <label className="c-field">
        <span>Keterangan</span>
        <input className="c-input" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="Contoh: beli es batu" />
      </label>
      <button type="submit" className="c-btn c-btn-ghost" disabled={busy || !amount || !reason.trim()}>
        Catat
      </button>
    </form>
  );
}

function CloseShift({ shift }: { shift: ShiftSummary }) {
  const { client, attempt, notify, refresh, syncPrints, snapshot } = useCounter();
  const salesOnPaper = snapshot?.config?.printing?.shiftSalesInfo !== false;
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [print, setPrint] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const key = useRef<{ key: string; signature: string } | null>(null);
  const counted = parseRupiah(text);
  const difference = counted - shift.expectedCash;

  async function close() {
    const signature = `${counted}:${note.trim()}:${print}`;
    if (key.current?.signature !== signature) key.current = { key: client.newId(), signature };
    setBusy(true);
    const done = await attempt(() =>
      client.send("POST", `shifts/${shift.id}/close`, { countedCash: counted, ...(note.trim() ? { note: note.trim() } : {}), print }, key.current!.key),
    );
    setBusy(false);
    if (!done) return;
    const printError = (done as { printError?: string | null }).printError;
    notify(printError ? "error" : "success", printError ? `Shift ditutup. Laporan tidak tercetak: ${printError}` : "Shift ditutup.");
    void syncPrints().catch(() => undefined);
    await refresh().catch(() => undefined);
  }

  return (
    <form
      className="c-card c-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (text) setConfirming(true);
      }}
    >
      <h2>Tutup shift</h2>
      <label className="c-field">
        <span>Uang tunai yang dihitung di laci</span>
        <input
          className="c-input c-input-big"
          inputMode="numeric"
          value={text ? rupiah(counted) : ""}
          placeholder="Rp 0"
          onChange={(e) => {
            setText(e.target.value.replace(/\D/g, ""));
            setConfirming(false);
          }}
        />
      </label>
      {text ? (
        <p className={`c-diff ${difference === 0 ? "c-diff-ok" : "c-diff-bad"}`} aria-live="polite">
          {difference === 0 ? "Pas dengan catatan." : difference > 0 ? `Lebih ${rupiah(difference)} dari catatan.` : `Kurang ${rupiah(-difference)} dari catatan.`}
        </p>
      ) : null}
      <label className="c-field">
        <span>Catatan</span>
        <input className="c-input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={difference !== 0 && text ? "Jelaskan selisihnya" : "Opsional"} />
      </label>
      <label className="c-switch">
        <input type="checkbox" checked={print} onChange={(e) => setPrint(e.target.checked)} />
        Cetak laporan shift
      </label>
      {print && !salesOnPaper ? <p className="c-muted">Laporan hanya memuat hitungan kas laci, sesuai pengaturan toko.</p> : null}
      {confirming ? (
        <div className="c-confirm" role="alert">
          <p>Tutup shift dengan kas {rupiah(counted)}? Setelah ditutup, penjualan baru butuh shift baru.</p>
          <div className="c-alert-actions">
            <button type="button" className="c-btn c-btn-ghost" onClick={() => setConfirming(false)}>
              Kembali
            </button>
            <button type="button" className="c-btn c-btn-danger" disabled={busy} onClick={close}>
              {busy ? <ServingSpinner /> : null}
              Ya, tutup shift
            </button>
          </div>
        </div>
      ) : (
        <button type="submit" className="c-btn c-btn-primary" disabled={!text}>
          Tutup shift
        </button>
      )}
    </form>
  );
}
