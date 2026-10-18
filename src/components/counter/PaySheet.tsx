"use client";

import { ServingSpinner } from "@/components/motion/ServingLoader";
import { useMemo, useRef, useState } from "react";
import { CounterApiError } from "@/lib/counter/api";
import { quickCash } from "@/lib/counter/cash";
import type { PaymentMethod } from "@/lib/counter/types";
import { useCounter } from "./CounterProvider";
import { Sheet } from "./Sheet";
import { IconCheck } from "./icons";
import { parseRupiah, rupiah } from "./format";

/*
 * Taking payment at the counter: cash with change, or an EDC card with the machine it went through
 * (when the store lists its machines, ADR-055) and its approval code, and a split
 * across several payments until nothing is left. Each payment keeps its id and idempotency key until
 * the server answers, so a payment whose answer was lost is sent again as the same payment, never as a
 * second one.
 */

export type PayTarget = { orderId: string } | { tableSessionId: string };

interface PaymentAnswer {
  payment: { id: string; amount: number; tendered: number | null; change: number | null };
  order: { outstanding: number } | null;
  tableSession: { outstanding: number } | null;
  /** Why the receipt did not print, when it was asked for and could not be. */
  printError: string | null;
  /** The store prints no receipt for takeaway (Studio); absent on older servers. */
  printSkipped?: "takeaway_receipt_off";
}

interface Pending {
  key: string;
  body: Record<string, unknown>;
  method: PaymentMethod;
  /** How the paid list names it, e.g. "Kartu debit (EDC) · BCA EDC 1". */
  label: string;
}

export function PaySheet({
  title,
  due,
  target: initialTarget,
  prepare,
  onClose,
}: {
  title: string;
  due: number;
  target: PayTarget | null;
  /** Makes the order the payment is for (first payment of a new cart). Null when it could not. */
  prepare?: () => Promise<{ target: PayTarget; due: number } | null>;
  onClose: (result: { paid: boolean; target: PayTarget | null }) => void;
}) {
  const { snapshot, client, notify, syncPrints, setOnline } = useCounter();
  const methods = useMemo(() => snapshot?.paymentMethods ?? [], [snapshot]);
  const terminals = useMemo(() => snapshot?.edcTerminals ?? [], [snapshot]);
  const [terminalId, setTerminalId] = useState<string | null>(terminals.length === 1 ? terminals[0].id : null);
  const [target, setTarget] = useState(initialTarget);
  const [outstanding, setOutstanding] = useState(due);
  const [methodCode, setMethodCode] = useState(methods[0]?.code ?? "");
  const [split, setSplit] = useState(false);
  const [amountText, setAmountText] = useState("");
  const [tenderedText, setTenderedText] = useState("");
  const [reference, setReference] = useState("");
  const [last4, setLast4] = useState("");
  const [paid, setPaid] = useState<{ id: string; name: string; amount: number }[]>([]);
  const [finished, setFinished] = useState<{ change: number; printError: string | null; printSkipped: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Pending | null>(null);
  const [retrying, setRetrying] = useState(false);
  /** The server warned that this approval code was already used today on the same machine. */
  const [reusedCode, setReusedCode] = useState<Pending | null>(null);

  const method = methods.find((m) => m.code === methodCode) ?? methods[0];
  // Split with nothing typed yet means the rest of the bill.
  const amount = split && amountText ? Math.min(parseRupiah(amountText), outstanding) : outstanding;
  const tendered = method?.type === "cash" ? (tenderedText ? parseRupiah(tenderedText) : amount) : 0;
  const change = method?.type === "cash" ? tendered - amount : 0;
  // The Studio range for this method; the payment that clears the bill may go below the minimum.
  const rangeProblem =
    method?.maxAmount != null && amount > method.maxAmount
      ? `Metode ini maksimal ${rupiah(method.maxAmount)} per pembayaran.`
      : method?.minAmount != null && amount < method.minAmount && amount !== outstanding
        ? `Metode ini minimal ${rupiah(method.minAmount)} per pembayaran.`
        : null;
  const terminal = method?.type === "card_present" ? terminals.find((t) => t.id === terminalId) : undefined;
  const isManager = snapshot?.cashier.permissions.includes("payment.config") ?? false;
  const studioEdcUrl = snapshot ? `/admin/m/${snapshot.store.merchant.slug}/payments#edc-${snapshot.store.id}` : "/admin";
  const ready =
    Boolean(method) &&
    amount > 0 &&
    !rangeProblem &&
    (method?.type === "cash" ? tendered >= amount : reference.length >= 4 && (last4.length === 0 || last4.length === 4) && (Boolean(terminal) || terminals.length === 0));

  async function send(p: Pending) {
    setBusy(true);
    setError(null);
    setReusedCode(null);
    try {
      const answer = await client.send<PaymentAnswer>("POST", "payments", p.body, p.key);
      pending.current = null;
      setRetrying(false);
      setOnline(true);
      const left = answer.order?.outstanding ?? answer.tableSession?.outstanding ?? 0;
      setPaid((list) => [...list, { id: answer.payment.id, name: p.label, amount: answer.payment.amount }]);
      setOutstanding(left);
      setAmountText("");
      setTenderedText("");
      setReference("");
      setLast4("");
      if (left === 0) {
        setFinished({ change: answer.payment.change ?? 0, printError: answer.printError ?? null, printSkipped: answer.printSkipped === "takeaway_receipt_off" });
      } else {
        setSplit(true);
        notify("success", `${rupiah(answer.payment.amount)} diterima. Sisa ${rupiah(left)}.`);
      }
      void syncPrints().catch(() => undefined);
    } catch (e) {
      if (e instanceof CounterApiError && e.isNetwork) {
        // Unknown whether it landed: only the same payment may be sent again.
        setOnline(false);
        setRetrying(true);
        setError("Koneksi terputus sebelum ada jawaban. Kirim ulang pembayaran yang sama; tidak akan tercatat dua kali.");
      } else {
        pending.current = null;
        setRetrying(false);
        setError(e instanceof Error ? e.message : "Pembayaran gagal.");
        // Nothing was saved; the cashier may check the slip and take it anyway, as a new request.
        if (e instanceof CounterApiError && e.details?.reason === "edc_reference_used") setReusedCode(p);
        if (e instanceof CounterApiError && typeof e.details?.outstanding === "number") setOutstanding(e.details.outstanding);
      }
    } finally {
      setBusy(false);
    }
  }

  async function pay() {
    if (!method || !ready) return;
    let payFor = target;
    if (!payFor) {
      if (!prepare) return;
      setBusy(true);
      const made = await prepare();
      setBusy(false);
      if (!made) return;
      payFor = made.target;
      setTarget(made.target);
      if (made.due !== outstanding) {
        setOutstanding(made.due);
        setError(`Total berubah menjadi ${rupiah(made.due)}. Periksa lalu bayar lagi.`);
        return;
      }
    }
    const body = {
      id: client.newId(),
      ...payFor,
      method: method.code,
      amount,
      ...(method.type === "cash" ? { tendered } : { referenceNo: reference, ...(terminal ? { edcTerminalId: terminal.id } : {}), ...(last4 ? { cardLast4: last4 } : {}) }),
      printReceipt: amount === outstanding,
    };
    const label = terminal ? `${method.name} · ${terminal.bank} ${terminal.name}` : method.name;
    pending.current = { key: client.newId(), body, method, label };
    await send(pending.current);
  }

  async function takeReusedCode() {
    if (!reusedCode) return;
    pending.current = { ...reusedCode, key: client.newId(), body: { ...reusedCode.body, confirmDuplicateReference: true } };
    await send(pending.current);
  }

  const close = () => onClose({ paid: finished !== null, target });

  if (finished) {
    return (
      <Sheet title={title} onClose={close} footer={<button type="button" className="c-btn c-btn-primary c-btn-xl" onClick={close} data-autofocus>Pesanan baru</button>}>
        <div className="c-success" role="status">
          <div className="c-success-mark">
            <IconCheck />
          </div>
          <h3>Lunas</h3>
          {finished.change > 0 ? (
            <div className="c-change">
              <span>Kembalian</span>
              <span>{rupiah(finished.change)}</span>
            </div>
          ) : (
            <p>Tidak ada kembalian.</p>
          )}
          {finished.printError ? (
            <p className="c-error" role="alert">
              Struk tidak tercetak: {finished.printError} Cetak dari menu Pesanan setelah printer siap.
            </p>
          ) : finished.printSkipped ? (
            <p>Struk bawa pulang tidak dicetak, sesuai pengaturan toko. Kalau tamu minta, cetak dari menu Pesanan.</p>
          ) : (
            <p>Struk dikirim ke printer kasir.</p>
          )}
        </div>
      </Sheet>
    );
  }

  const keypad = (digit: string) => {
    setTenderedText((text) => (digit === "⌫" ? text.slice(0, -1) : (text + digit).replace(/^0+/, "").slice(0, 12)));
  };

  return (
    <Sheet
      title={title}
      onClose={close}
      wide
      footer={
        <button type="button" className="c-btn c-btn-primary c-btn-xl" disabled={busy || (!retrying && !ready)} onClick={() => (retrying && pending.current ? send(pending.current) : pay())}>
          {busy ? <ServingSpinner /> : null}
          {retrying ? "Kirim ulang pembayaran" : method?.type === "cash" ? `Terima ${rupiah(amount)} tunai` : `Simpan pembayaran kartu ${rupiah(amount)}`}
        </button>
      }
    >
      <div className="c-pay">
        <div className="c-pay-summary">
          <div className="c-due">
            <span>{paid.length ? "Sisa tagihan" : "Total tagihan"}</span>
            <strong aria-live="polite">{rupiah(outstanding)}</strong>
          </div>
          {paid.length ? (
            <ul className="c-paid-list" aria-label="Sudah dibayar">
              {paid.map((p) => (
                <li key={p.id}>
                  <span>{p.name}</span>
                  <strong>{rupiah(p.amount)}</strong>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="c-methods" role="radiogroup" aria-label="Metode bayar">
            {methods.map((m) => (
              <button key={m.code} type="button" role="radio" aria-checked={m.code === method?.code} className="c-option" disabled={retrying} onClick={() => setMethodCode(m.code)}>
                <span className="c-option-name">{m.name}</span>
              </button>
            ))}
          </div>
          {methods.length === 0 ? <p className="c-error">Toko belum mengaktifkan metode bayar di kasir.</p> : null}
          {rangeProblem ? <p className="c-error">{rangeProblem}</p> : null}
          <label className="c-switch">
            <input type="checkbox" checked={split} disabled={retrying} onChange={(e) => setSplit(e.target.checked)} />
            Bagi pembayaran (split bill)
          </label>
          {split ? (
            <label className="c-field">
              <span>Jumlah dibayar sekarang</span>
              <input className="c-input c-input-big" inputMode="numeric" disabled={retrying} value={amountText ? rupiah(parseRupiah(amountText)) : ""} placeholder={rupiah(outstanding)} onChange={(e) => setAmountText(e.target.value.replace(/\D/g, ""))} />
            </label>
          ) : null}
        </div>

        <div className="c-pay-summary">
          {method?.type === "cash" ? (
            <>
              <label className="c-field">
                <span>Uang diterima</span>
                <input className="c-input c-input-big" inputMode="numeric" disabled={retrying} value={tenderedText ? rupiah(parseRupiah(tenderedText)) : ""} placeholder={rupiah(amount)} onChange={(e) => setTenderedText(e.target.value.replace(/\D/g, ""))} />
              </label>
              <div className="c-quick" role="group" aria-label="Uang pas dan pecahan">
                {quickCash(amount).map((value) => (
                  <button key={value} type="button" className="c-btn c-btn-ghost" disabled={retrying} onClick={() => setTenderedText(String(value))}>
                    {value === amount ? "Uang pas" : rupiah(value)}
                  </button>
                ))}
              </div>
              {!split ? (
                <div className="c-keypad" aria-label="Papan angka">
                  {["1", "2", "3", "4", "5", "6", "7", "8", "9", "000", "0", "⌫"].map((key) => (
                    <button key={key} type="button" className="c-key" disabled={retrying} onClick={() => keypad(key)} aria-label={key === "⌫" ? "Hapus angka" : key}>
                      {key}
                    </button>
                  ))}
                </div>
              ) : null}
              {tendered > amount ? (
                <div className="c-change" aria-live="polite">
                  <span>Kembalian</span>
                  <span>{rupiah(change)}</span>
                </div>
              ) : null}
              {tendered < amount ? <p className="c-error">Uang diterima kurang {rupiah(amount - tendered)}.</p> : null}
            </>
          ) : method ? (
            <>
              {terminals.length ? (
              <div className="c-field">
                <span id="edc-terminal-label">1. Pilih mesin EDC yang dipakai</span>
                <div className="c-methods" role="radiogroup" aria-labelledby="edc-terminal-label">
                  {terminals.map((t) => (
                    <button key={t.id} type="button" role="radio" aria-checked={t.id === terminal?.id} className="c-option c-terminal" disabled={retrying} onClick={() => setTerminalId(t.id)}>
                      <span className="c-option-name">{t.bank}</span>
                      <span className="c-option-price">{t.name}</span>
                    </button>
                  ))}
                </div>
              </div>
              ) : (
                // No machine listed yet: the card is taken as before, without one, and counts under "Tanpa
                // mesin" (ADR-055). Only the hint about Studio changes with who is at the till.
                <p className="c-muted" role="note">
                  Cabang ini belum punya daftar mesin EDC, jadi pembayaran kartu dicatat tanpa mesin.{" "}
                  {isManager ? (
                    <a className="c-link" href={studioEdcUrl} target="_blank" rel="noreferrer">
                      Tambahkan mesin di Studio
                    </a>
                  ) : (
                    "Manajer bisa menambahkannya di Studio."
                  )}
                </p>
              )}
              <div className="c-edc-codes">
                <label className="c-field">
                  <span>
                    {terminals.length
                      ? `2. Gesek kartu ${rupiah(amount)} di mesin itu, lalu ketik kode approval dari struk EDC`
                      : `Gesek kartu ${rupiah(amount)} di mesin EDC, lalu ketik kode approval dari struk`}
                  </span>
                  <input
                    className="c-input c-input-big c-code"
                    value={reference}
                    disabled={retrying}
                    maxLength={8}
                    inputMode="text"
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="4–8 huruf atau angka"
                    onChange={(e) => {
                      setReference(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8));
                      setReusedCode(null);
                    }}
                  />
                </label>
                <label className="c-field">
                  <span>4 digit kartu · opsional</span>
                  <input
                    className="c-input c-input-big c-code"
                    value={last4}
                    disabled={retrying}
                    maxLength={4}
                    inputMode="numeric"
                    autoComplete="off"
                    onChange={(e) => setLast4(e.target.value.replace(/\D/g, "").slice(0, 4))}
                  />
                </label>
              </div>
              {!terminal && terminals.length ? <p className="c-muted">Pilih mesin EDC yang dipakai tamu.</p> : null}
            </>
          ) : null}
          {error ? (
            <p className="c-error" role="alert">
              {error}
            </p>
          ) : null}
          {reusedCode ? (
            <button type="button" className="c-btn c-btn-ghost" disabled={busy} onClick={takeReusedCode}>
              Kode sudah dicek, terima tetap
            </button>
          ) : null}
        </div>
      </div>
    </Sheet>
  );
}
