"use client";

import { ServingSpinner } from "@/components/motion/ServingLoader";
import { Fragment, useRef, useState, type FormEvent } from "react";
import type { ShiftSummary } from "@/lib/counter/types";
import { edcTerminalLabel } from "@/lib/printing/layout";
import { releasedHoldsNote } from "@/lib/counter/member-copy";
import { useCounter } from "./CounterProvider";
import { DayCloseButton, SalesBreakdown } from "./DayClose";
import { OpenShiftScreen } from "./Gates";
import { parseRupiah, rupiah, timeOf } from "./format";

/*
 * The cashier's shift: cash expected in the drawer, sales per payment method and per EDC machine, cash in and out during
 * the shift, and closing it with the counted cash. Each form keeps its command id until the server
 * answers, so a retry after a lost answer is the same command.
 */

export function ShiftScreen() {
  const { snapshot } = useCounter();
  const shift = snapshot?.shift ?? null;
  // The cash typed in the close form, shared with the table so the cash difference shows as it is typed.
  const [countedText, setCountedText] = useState("");
  if (!shift) return <OpenShiftScreen />;
  const tz = snapshot?.store.timezone ?? "Asia/Jakarta";
  const canManage = snapshot?.cashier.permissions.includes("shift.manage") ?? false;
  const counted = shift.countedCash ?? (countedText ? parseRupiah(countedText) : null);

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
          {shift.cashOut ? (
            <div>
              <dt>Kas keluar</dt>
              <dd>−{rupiah(shift.cashOut)}</dd>
            </div>
          ) : null}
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
        <ShiftSales shift={shift} />
        {shift.otherShiftPayments?.count ? (
          <p className="c-muted c-method-note">
            Pembayaran dari pesanan shift lain: {shift.otherShiftPayments.count} ({rupiah(shift.otherShiftPayments.amount)}). Uangnya masuk shift ini;
            pesanan dan penjualannya dihitung di shift asalnya.
          </p>
        ) : null}
        <MethodTable shift={shift} counted={counted} />
        <DayCloseButton />
      </section>
      {canManage ? (
        <div className="c-stack">
          <CashMovement />
          <CloseShift shift={shift} text={countedText} setText={setCountedText} />
        </div>
      ) : (
        <p className="c-muted">Hanya supervisor yang bisa mencatat kas dan menutup shift.</p>
      )}
    </div>
  );
}

/**
 * The shift's orders and sales, in the day close's order so the lines add up to bersih (#451). Bersih
 * leaves out cancelled orders and counts each order at its total after voids (QA round 1).
 */
export function ShiftSales({
  shift,
}: {
  shift: Pick<ShiftSummary, "orderCount" | "cancelledOrderCount" | "grossSales" | "discountTotal" | "chargeTotal" | "roundingTotal" | "salesTotal">;
}) {
  return (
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
      <SalesBreakdown gross={shift.grossSales} discount={shift.discountTotal} charge={shift.chargeTotal} rounding={shift.roundingTotal} net={shift.salesTotal} />
    </dl>
  );
}

/**
 * Under a way of paying, what went back on its payments: "dikembalikan" is money that left (cash from the
 * drawer, or marked done in Studio), "menunggu dikembalikan" still waits in Studio "Refund menunggu" (EDC,
 * QRIS) and is not taken off "bersih" until it goes (QA round 1, review of #312).
 */
function RefundRows({ amount, refunded, pending }: { amount: number; refunded: number; pending: number }) {
  if (!refunded && !pending) return null;
  return (
    <>
      {refunded ? (
        <tr className="c-method-sub">
          <th scope="row">Dikembalikan</th>
          <td />
          <td>−{rupiah(refunded)}</td>
          <td />
        </tr>
      ) : null}
      {pending ? (
        <tr className="c-method-sub">
          <th scope="row">Menunggu dikembalikan</th>
          <td />
          <td>{rupiah(pending)}</td>
          <td />
        </tr>
      ) : null}
      {refunded ? (
        <tr className="c-method-sub">
          <th scope="row">Bersih</th>
          <td />
          <td>{rupiah(amount - refunded)}</td>
          <td />
        </tr>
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

/*
 * Sales per way of paying (board f1-tutup-shift): Tunai with the drawer count and its difference, QRIS, and
 * Kartu split per EDC machine so each machine's settlement slip can be matched. Only cash has a difference.
 */
function MethodTable({ shift, counted }: { shift: ShiftSummary; counted: number | null }) {
  const sum = (rows: ShiftSummary["payments"]) =>
    rows.reduce(
      (a, p) => ({ count: a.count + p.count, amount: a.amount + p.amount, refunded: a.refunded + (p.refunded ?? 0), pending: a.pending + (p.refundPending ?? 0) }),
      { count: 0, amount: 0, refunded: 0, pending: 0 },
    );
  const typeOf = (p: ShiftSummary["payments"][number]) => p.type ?? (p.method === "cash_at_counter" ? "cash" : p.method.startsWith("edc") ? "card_present" : "other");
  const cash = sum(shift.payments.filter((p) => typeOf(p) === "cash"));
  const card = sum(shift.payments.filter((p) => typeOf(p) === "card_present"));
  const qris = sum(shift.payments.filter((p) => typeOf(p) === "qris"));
  const others = shift.payments.filter((p) => !["cash", "card_present", "qris"].includes(typeOf(p)));
  const all = sum(shift.payments);
  const difference = counted === null ? null : (shift.cashDifference ?? counted - shift.expectedCash);
  const signed = (n: number) => (n === 0 ? rupiah(0) : n > 0 ? `+${rupiah(n)}` : `−${rupiah(-n)}`);

  return (
    <div className="c-method-wrap">
      <table className="c-method-table">
        <caption>Per cara bayar</caption>
        <thead>
          <tr>
            <th scope="col">Cara bayar</th>
            <th scope="col">Transaksi</th>
            <th scope="col">Total</th>
            <th scope="col">Selisih</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Tunai</th>
            <td>{cash.count}</td>
            <td>{rupiah(cash.amount)}</td>
            <td className={difference === null ? "c-muted" : difference === 0 ? "c-ok" : "c-bad"}>{difference === null ? "—" : signed(difference)}</td>
          </tr>
          <RefundRows amount={cash.amount} refunded={cash.refunded} pending={cash.pending} />
          {counted !== null ? (
            <tr className="c-method-sub">
              <th scope="row">Dihitung di laci</th>
              <td />
              <td>{rupiah(counted)}</td>
              <td />
            </tr>
          ) : null}
          {/* Counter takes no QRIS yet (#194): the row shows once there is a figure, not as a standing Rp0. */}
          {qris.count > 0 ? (
            <tr>
              <th scope="row">
                QRIS <span className="c-muted">pembayaran online</span>
              </th>
              <td>{qris.count}</td>
              <td>{rupiah(qris.amount)}</td>
              <td className="c-muted">—</td>
            </tr>
          ) : null}
          {qris.count > 0 ? <RefundRows amount={qris.amount} refunded={qris.refunded} pending={qris.pending} /> : null}
          <tr>
            <th scope="row">
              Kartu <span className="c-muted">cocokkan struk EDC</span>
            </th>
            <td>{card.count}</td>
            <td>{rupiah(card.amount)}</td>
            <td className="c-muted">—</td>
          </tr>
          {(shift.edcTerminals ?? []).map((t) => (
            <tr key={t.terminalId ?? "none"} className="c-method-sub">
              <th scope="row">{edcTerminalLabel(t)}</th>
              <td>{t.count}</td>
              <td>{rupiah(t.amount)}</td>
              <td />
            </tr>
          ))}
          <RefundRows amount={card.amount} refunded={card.refunded} pending={card.pending} />
          {others.map((p) => (
            <Fragment key={p.method}>
              <tr>
                <th scope="row">{p.name}</th>
                <td>{p.count}</td>
                <td>{rupiah(p.amount)}</td>
                <td className="c-muted">—</td>
              </tr>
              <RefundRows amount={p.amount} refunded={p.refunded ?? 0} pending={p.refundPending ?? 0} />
            </Fragment>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Semua</th>
            <td>{all.count}</td>
            <td>{rupiah(all.amount)}</td>
            <td />
          </tr>
        </tfoot>
      </table>
      <p className="c-muted c-method-note">Total Kartu per mesin dicocokkan dengan struk settlement EDC. Selisih hanya dihitung untuk tunai.</p>
    </div>
  );
}

/**
 * What the till says after a close. The shift is closed either way, so that is a success; a report
 * that did not print is its own error beside it, not the close's colour (QA N2 on #607).
 */
export function shiftClosedNotices(released: string, printError: string | null | undefined): { tone: "success" | "error"; text: string }[] {
  const closed = { tone: "success" as const, text: `Shift ditutup.${released}` };
  return printError ? [closed, { tone: "error", text: `Laporan tidak tercetak: ${printError}` }] : [closed];
}

function CloseShift({ shift, text, setText }: { shift: ShiftSummary; text: string; setText: (v: string) => void }) {
  const { client, attempt, notify, refresh, syncPrints, snapshot } = useCounter();
  const salesOnPaper = snapshot?.config?.printing?.shiftSalesInfo !== false;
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
    const released = releasedHoldsNote((done as { shift?: ShiftSummary }).shift?.releasedVoucherHolds);
    for (const notice of shiftClosedNotices(released, printError)) notify(notice.tone, notice.text);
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
        <input className="c-input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder={difference !== 0 && text ? "Jelaskan selisihnya" : "Opsional"} />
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
