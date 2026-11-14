"use client";

import { ServingSpinner } from "@/components/motion/ServingLoader";
import QRCode from "qrcode";
import { useEffect, useMemo, useRef, useState } from "react";
import { CounterApiError } from "@/lib/counter/api";
import { nationalPhone } from "@/lib/counter/receipt";
import { cardDetailsReady, methodRangeProblem, quickCash, tenderedProblem } from "@/lib/counter/cash";
import type { PaymentMethod } from "@/lib/counter/types";
import { WhatsAppReceipt } from "./WhatsAppReceipt";
import { MemberPanel } from "./MemberPanel";
import { useCounter } from "./CounterProvider";
import { Sheet } from "./Sheet";
import { IconCheck } from "./icons";
import { moveInRadioGroup, radioTabIndex } from "./radio";
import { parseRupiah, rupiah } from "./format";

/*
 * Taking payment at the counter: cash with change, or an EDC card with the machine it went through
 * (when the store lists its machines, ADR-055) and its approval code, and a split
 * across several payments until nothing is left. Each payment keeps its id and idempotency key until
 * the server answers, so a payment whose answer was lost is sent again as the same payment, never as a
 * second one. QRIS (#154) is shown here through the merchant's gateway and needs a connection: the
 * sheet only shows the QR and asks the server, which alone decides it is paid (from Midtrans).
 */

/** The QRIS choice, next to the store's counter methods. */
const QRIS = "__qris";
/** How often the sheet asks the server about a QR the guest may be paying. */
const QRIS_POLL_MS = 3_000;
/** Past the server's `printPendingUntil` by this much before asking again, for a tablet clock a little off. */
const RECEIPT_RECHECK_MARGIN_MS = 500;
/** Never ask again sooner than this, however the clocks disagree. */
const RECEIPT_RECHECK_MIN_MS = 1_000;
/** After a re-read that did not get through (the till's connection dropped), the next try. */
const RECEIPT_RETRY_MS = 3_000;
/** Re-reads the sheet makes on its own before it says it could not check; the cashier can ask again. */
const RECEIPT_READS = 3;

interface QrisAnswer {
  payment: { id: string; status: "pending" | "paid" | "expired" | "failed" | "cancelled"; amount: number; qrString: string | null; expiresAt: string | null };
  order: { outstanding: number } | null;
  tableSession: { outstanding: number } | null;
  /** For the QRIS that cleared the bill: why its receipt did not print. */
  printError?: string | null;
  printSkipped?: "takeaway_receipt_off";
  /** The receipt's job is not written yet, a moment after settlement: not known, neither sent nor failed. */
  printPending?: true;
  /** With printPending: when the server will decide (ISO). */
  printPendingUntil?: string;
}

interface QrisState {
  id: string;
  amount: number;
  status: QrisAnswer["payment"]["status"] | "starting";
  qrString: string | null;
  expiresAt: number | null;
}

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
  warning = null,
  receiptPhone = null,
  orderPhone = null,
  onClose,
  onCartNumber,
  onPaid,
}: {
  title: string;
  due: number;
  target: PayTarget | null;
  /** Said before the money is taken, without blocking it (a stock shortfall, #442). */
  warning?: string | null;
  /**
   * Makes the order the payment is for (first payment of a new cart). Null when it could not.
   * `customerPhone`: the number "Pelanggan" looked up, which the order collects on instead of the cart's (#608).
   */
  prepare?: (customerPhone?: string) => Promise<{ target: PayTarget; due: number } | null>;
  /**
   * A cart (no order yet): the number "Cari" looked up, or null when the cashier took it back by typing
   * (#608, Hermes 5606931757). The screen keeps it in the cart's own field, so every way the cart becomes
   * an order carries it: paying here, "Simpan, bayar nanti", "Kirim ke meja", a retry, a reopened sheet.
   */
  onCartNumber?: (phone: string | null) => void;
  /** The cart's "No. HP pelanggan (poin)", offered for the WhatsApp receipt once paid (#402). */
  receiptPhone?: string | null;
  /**
   * The number already on the order, masked, when it is paid from Pesanan (#606): the receipt goes to
   * it in one tap, and "Pelanggan" opens on it (M3 on #607). The till never has the full number.
   */
  orderPhone?: string | null;
  onClose: (result: { paid: boolean; target: PayTarget | null }) => void;
  /** Once, when the bill is paid in full, while the sheet still shows "Lunas": the guest-facing screen says thanks now (#1393). */
  onPaid?: () => void;
}) {
  const { snapshot, client, notify, syncPrints, setOnline, online } = useCounter();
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
  const [finished, setFinished] = useState<{ change: number; printError: string | null; printSkipped: boolean; qris?: { id: string; printPending: boolean; pendingUntil: string | null } } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Pending | null>(null);
  const [retrying, setRetrying] = useState(false);
  /** The server warned that this approval code was already used today on the same machine. */
  const [reusedCode, setReusedCode] = useState<Pending | null>(null);
  const [qris, setQris] = useState<QrisState | null>(null);
  // What "Pelanggan" put on the order (#608): `phone` for a cart not yet an order, null once the order
  // holds it. Set at all, the receipt reads the order's number rather than the cart's.
  const [panelNumber, setPanelNumber] = useState<{ phone: string | null } | null>(null);
  const [qrDrawn, setQrDrawn] = useState<{ text: string; url: string } | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const qrisAvailable = snapshot?.counterQris?.available ?? false;
  // QRIS needs the gateway and a connection; it shows with the reason when it cannot be used.
  const qrisBlocked = !qrisAvailable ? "QRIS belum aktif" : !online ? "Perlu internet" : null;
  const qrisSelected = methodCode === QRIS;

  const method = qrisSelected ? undefined : (methods.find((m) => m.code === methodCode) ?? methods[0]);
  // Split with nothing typed yet means the rest of the bill.
  const amount = split && amountText ? Math.min(parseRupiah(amountText), outstanding) : outstanding;
  const tendered = method?.type === "cash" ? (tenderedText ? parseRupiah(tenderedText) : amount) : 0;
  const change = method?.type === "cash" ? tendered - amount : 0;
  const tenderedTooHigh = method?.type === "cash" ? tenderedProblem(tendered) : null;
  // The Studio range for this method, QRIS included; the payment that clears the bill may go below the minimum.
  const range = methodRangeProblem(qrisSelected ? snapshot?.counterQris : method, amount, outstanding);
  const rangeProblem = range ? `Metode ini ${range.kind === "max" ? "maksimal" : "minimal"} ${rupiah(range.limit)} per pembayaran.` : null;
  const terminal = method?.type === "card_present" ? terminals.find((t) => t.id === terminalId) : undefined;
  const isManager = snapshot?.cashier.permissions.includes("payment.config") ?? false;
  const studioEdcUrl = snapshot ? `/admin/m/${snapshot.store.merchant.slug}/payments#edc-${snapshot.store.id}` : "/admin";
  // One Tab stop per radio group, on the chosen radio (#404); QRIS is the last method.
  const methodRadios = [
    ...methods.map((m) => ({ checked: m.code === method?.code, disabled: retrying || Boolean(qris) })),
    { checked: qrisSelected, disabled: retrying || Boolean(qrisBlocked) || (Boolean(qris) && !qrisSelected) },
  ];
  const terminalRadios = terminals.map((t) => ({ checked: t.id === terminal?.id, disabled: retrying }));
  const ready =
    !qrisSelected &&
    Boolean(method) &&
    amount > 0 &&
    !rangeProblem &&
    (method?.type === "cash" ? tendered >= amount && !tenderedTooHigh : cardDetailsReady({ reference, last4, terminalPicked: Boolean(terminal), terminalCount: terminals.length }));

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

  /** The order or bill to pay; a new cart becomes an order first. Null when it could not, or its total changed. */
  async function payTarget(): Promise<PayTarget | null> {
    if (target) return target;
    if (!prepare) return null;
    setBusy(true);
    const made = await prepare(panelNumber?.phone ?? undefined);
    setBusy(false);
    if (!made) return null;
    setTarget(made.target);
    if (made.due !== outstanding) {
      setOutstanding(made.due);
      setError(`Total berubah menjadi ${rupiah(made.due)}. Periksa lalu bayar lagi.`);
      return null;
    }
    return made.target;
  }

  /** The order for "Pelanggan" (#403); a table's bill has its own panel (#611). */
  async function memberOrder(): Promise<string | null> {
    const payFor = await payTarget();
    return payFor && "orderId" in payFor ? payFor.orderId : null;
  }
  const memberLookup = snapshot?.memberLookup;
  // A table bill gets the panel too, for the whole bill (#611, ADR-081).
  const billId = target && "tableSessionId" in target ? target.tableSessionId : null;
  const memberOffered = Boolean(memberLookup?.available) && (target ? true : Boolean(prepare));

  async function pay() {
    if (!method || !ready) return;
    const payFor = await payTarget();
    if (!payFor) return;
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

  /** A QRIS answer from the server: paid closes this part like any payment; ended clears the QR. */
  function applyQris(answer: QrisAnswer) {
    const p = answer.payment;
    if (p.status === "paid") {
      const left = answer.order?.outstanding ?? answer.tableSession?.outstanding ?? 0;
      setQris(null);
      setPaid((list) => (list.some((x) => x.id === p.id) ? list : [...list, { id: p.id, name: "QRIS", amount: p.amount }]));
      setOutstanding(left);
      setAmountText("");
      if (left === 0) {
        setFinished({
          change: 0,
          printError: answer.printError ?? null,
          printSkipped: answer.printSkipped === "takeaway_receipt_off",
          qris: { id: p.id, printPending: answer.printPending === true, pendingUntil: answer.printPendingUntil ?? null },
        });
        void syncPrints().catch(() => undefined);
      }
      else {
        setSplit(true);
        notify("success", `QRIS ${rupiah(p.amount)} lunas. Sisa ${rupiah(left)}.`);
      }
      return;
    }
    setQris({ id: p.id, amount: p.amount, status: p.status, qrString: p.qrString, expiresAt: p.expiresAt ? new Date(p.expiresAt).getTime() : null });
  }

  async function startQris(fresh: boolean) {
    if (qrisBlocked || amount <= 0 || rangeProblem) return;
    const payFor = await payTarget();
    if (!payFor) return;
    // The same id until the server answers, so a lost answer asks for the same QR, never a second charge.
    const id = !fresh && qris && (qris.status === "starting" || (qris.status === "pending" && !qris.qrString)) ? qris.id : client.newId();
    setQris({ id, amount, status: "starting", qrString: null, expiresAt: null });
    setBusy(true);
    setError(null);
    try {
      applyQris(await client.send<QrisAnswer>("POST", "payments/qris", { id, ...payFor, amount }, id));
      setOnline(true);
    } catch (e) {
      if (e instanceof CounterApiError && e.isNetwork) setOnline(false);
      setError(e instanceof Error ? e.message : "QRIS tidak bisa dibuat.");
      // Kept only when trying again may help: the same id is asked for again.
      const retry = e instanceof CounterApiError && (e.isNetwork || e.details?.reason === "qris_retry");
      if (!retry) setQris(null);
      if (e instanceof CounterApiError && typeof e.details?.outstanding === "number") setOutstanding(e.details.outstanding);
    } finally {
      setBusy(false);
    }
  }

  async function checkQris() {
    if (!qris || qris.status === "starting") return;
    setBusy(true);
    try {
      applyQris(await client.get<QrisAnswer>(`payments/${qris.id}`));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Status QRIS belum bisa dicek.");
    } finally {
      setBusy(false);
    }
  }

  /** "Ganti cara bayar": the QR is cancelled at the gateway first; one paid meanwhile counts as paid. */
  async function leaveQris() {
    if (qris && (qris.status === "pending" || qris.status === "starting")) {
      setBusy(true);
      try {
        const answer = await client.send<QrisAnswer>("POST", `payments/${qris.id}/cancel`, {});
        if (answer.payment.status === "paid") {
          applyQris(answer);
          return;
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "QRIS belum bisa dibatalkan.");
        return;
      } finally {
        setBusy(false);
      }
    }
    setQris(null);
    setError(null);
    setMethodCode(methods[0]?.code ?? "");
  }

  // While the guest may be paying: ask the server every few seconds, and count down the QR's time.
  const waiting = qris?.status === "pending" && Boolean(qris.qrString);
  const qrisId = qris?.id;
  useEffect(() => {
    if (!waiting || !qrisId) return;
    const timer = window.setInterval(() => {
      setClock(Date.now());
      client
        .get<QrisAnswer>(`payments/${qrisId}`)
        .then(applyQris)
        .catch(() => undefined);
    }, QRIS_POLL_MS);
    const tick = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- polls one QR; applyQris only sets state
  }, [waiting, qrisId, client]);

  const qrString = qris?.qrString ?? null;
  useEffect(() => {
    if (!qrString) return;
    let live = true;
    QRCode.toDataURL(qrString, { margin: 1, width: 360, errorCorrectionLevel: "M" })
      .then((url) => {
        if (live) setQrDrawn({ text: qrString, url });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [qrString]);
  const qrImage = qrDrawn && qrDrawn.text === qrString ? qrDrawn.url : null;

  const secondsLeft = qris?.expiresAt ? Math.max(0, Math.floor((qris.expiresAt - clock) / 1000)) : null;
  const qrisExpired = qris !== null && (qris.status === "expired" || (qris.status === "pending" && secondsLeft === 0));

  const isPaid = finished !== null;
  const paidRef = useRef(onPaid);
  useEffect(() => {
    paidRef.current = onPaid;
  });
  useEffect(() => {
    if (isPaid) paidRef.current?.();
  }, [isPaid]);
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
          <ReceiptNote
            initial={{ printError: finished.printError, printSkipped: finished.printSkipped, printPending: finished.qris?.printPending ?? false, pendingUntil: finished.qris?.pendingUntil ?? null }}
            qris={Boolean(finished.qris)}
            recheck={finished.qris?.printPending ? () => client.get<QrisAnswer>(`payments/${finished.qris!.id}`) : undefined}
          />
          {/* One order: its receipt by WhatsApp. A table bill (several orders) is not offered yet (D4 of the #402 plan). */}
          {target && "orderId" in target ? <WhatsAppReceipt orderId={target.orderId} initialPhone={panelNumber ? null : receiptPhone} orderPhone={receiptPhone && !panelNumber ? null : orderPhone} /> : null}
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
        qrisSelected ? (
          waiting || qrisExpired ? (
            <button type="button" className="c-btn c-btn-primary c-btn-xl" disabled={busy} onClick={checkQris}>
              {busy ? <ServingSpinner /> : null}
              Cek status
            </button>
          ) : (
            <button type="button" className="c-btn c-btn-primary c-btn-xl" disabled={busy || Boolean(qrisBlocked) || amount <= 0 || qrisExpired || Boolean(rangeProblem)} onClick={() => startQris(false)}>
              {busy ? <ServingSpinner /> : null}
              {qris?.status === "starting" ? "Coba buat kode lagi" : `Buat kode QRIS ${rupiah(amount)}`}
            </button>
          )
        ) : (
          <button type="button" className="c-btn c-btn-primary c-btn-xl" disabled={busy || (!retrying && !ready)} onClick={() => (retrying && pending.current ? send(pending.current) : pay())}>
            {busy ? <ServingSpinner /> : null}
            {retrying ? "Kirim ulang pembayaran" : method?.type === "cash" ? `Terima ${rupiah(amount)} tunai` : `Simpan pembayaran kartu ${rupiah(amount)}`}
          </button>
        )
      }
    >
      <div className="c-pay">
        <div className="c-pay-summary">
          {/* Kept through a split too: each part is a moment to offer a swap (review of #454). */}
          <PayWarning text={warning} />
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
            {methods.map((m, index) => (
              <button
                key={m.code}
                type="button"
                role="radio"
                aria-checked={m.code === method?.code}
                tabIndex={radioTabIndex(methodRadios, index)}
                onKeyDown={moveInRadioGroup}
                className="c-option"
                disabled={retrying || Boolean(qris)}
                onClick={() => setMethodCode(m.code)}
              >
                <span className="c-option-name">{m.name}</span>
              </button>
            ))}
            <button
              type="button"
              role="radio"
              aria-checked={qrisSelected}
              tabIndex={radioTabIndex(methodRadios, methods.length)}
              onKeyDown={moveInRadioGroup}
              className="c-option c-terminal"
              disabled={retrying || Boolean(qrisBlocked) || (Boolean(qris) && !qrisSelected)}
              aria-describedby={qrisBlocked ? "qris-blocked" : undefined}
              onClick={() => setMethodCode(QRIS)}
            >
              <span className="c-option-name">QRIS</span>
              {qrisBlocked ? (
                <span className="c-option-price" id="qris-blocked">
                  {qrisBlocked}
                </span>
              ) : null}
            </button>
          </div>
          {memberOffered ? (
            <MemberPanel
              api={client}
              online={online}
              codeAvailable={memberLookup?.codeAvailable ?? false}
              initialPhone={receiptPhone ? nationalPhone(receiptPhone) : null}
              mode={memberLookup?.mode}
              orderId={initialTarget && "orderId" in initialTarget ? initialTarget.orderId : null}
              locked={paid.length > 0 || retrying || Boolean(qris)}
              ensureOrder={memberOrder}
              onOrder={(order) => setOutstanding(order.outstanding)}
              onNumber={(number) => {
                setPanelNumber(number);
                // Only a cart's number goes up; `{ phone: null }` means the order itself holds it.
                if (number === null || number.phone !== null) onCartNumber?.(number?.phone ?? null);
              }}
              orderNow={target && "orderId" in target ? target.orderId : null}
              billId={billId}
              canReveal={snapshot?.cashier.permissions.includes("order.discount") ?? false}
            />
          ) : null}
          {methods.length === 0 ? <p className="c-error">Toko belum mengaktifkan metode bayar di kasir.</p> : null}
          {rangeProblem ? <p className="c-error">{rangeProblem}</p> : null}
          <label className="c-switch">
            <input type="checkbox" checked={split} disabled={retrying || Boolean(qris)} onChange={(e) => setSplit(e.target.checked)} />
            Bagi pembayaran (split bill)
          </label>
          {split ? (
            <label className="c-field">
              <span>Jumlah dibayar sekarang</span>
              <input className="c-input c-input-big" inputMode="numeric" disabled={retrying || Boolean(qris)} value={amountText ? rupiah(parseRupiah(amountText)) : ""} placeholder={rupiah(outstanding)} onChange={(e) => setAmountText(e.target.value.replace(/\D/g, ""))} />
            </label>
          ) : null}
        </div>

        <div className="c-pay-summary">
          {qrisSelected ? (
            <QrisPanel
              qris={qris}
              image={qrImage}
              amount={amount}
              expired={qrisExpired}
              secondsLeft={secondsLeft}
              busy={busy}
              onNew={() => startQris(true)}
              onLeave={leaveQris}
            />
          ) : method?.type === "cash" ? (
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
              {tenderedTooHigh ? <p className="c-error" role="alert">{tenderedTooHigh}</p> : null}
              {tendered > amount && !tenderedTooHigh ? (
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
                  {terminals.map((t, index) => (
                    <button
                      key={t.id}
                      type="button"
                      role="radio"
                      aria-checked={t.id === terminal?.id}
                      tabIndex={radioTabIndex(terminalRadios, index)}
                      onKeyDown={moveInRadioGroup}
                      className="c-option c-terminal"
                      disabled={retrying}
                      onClick={() => setTerminalId(t.id)}
                    >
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

/** A warning shown above the total, before each payment of a split too; the payment buttons stay as they are. */
export function PayWarning({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return (
    <p className="c-pay-warning" role="status">
      {text}
    </p>
  );
}

/** The QR the guest scans, its time left, and what the cashier can do (board f1-bayar). */
function QrisPanel({
  qris,
  image,
  amount,
  expired,
  secondsLeft,
  busy,
  onNew,
  onLeave,
}: {
  qris: QrisState | null;
  image: string | null;
  amount: number;
  expired: boolean;
  secondsLeft: number | null;
  busy: boolean;
  onNew: () => void;
  onLeave: () => void;
}) {
  if (!qris || qris.status === "starting" || (qris.status === "pending" && !qris.qrString)) {
    return (
      <div className="c-field" role="note">
        <strong>QRIS {rupiah(amount)}</strong>
        <p className="c-muted">Buat kode, lalu tunjukkan layar ini ke tamu. Status lunas hanya dari konfirmasi penyedia pembayaran, bukan dari layar tamu.</p>
        {qris ? (
          <button type="button" className="c-btn c-btn-ghost" disabled={busy} onClick={onLeave}>
            Ganti cara bayar
          </button>
        ) : null}
      </div>
    );
  }
  const mmss = secondsLeft === null ? null : `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`;
  return (
    <div className="c-qris">
      {expired || qris.status !== "pending" ? null : (
        <div className="c-qris-code">
          {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL drawn here; nothing for next/image to optimise */}
          {image ? <img src={image} alt={`Kode QRIS untuk ${rupiah(qris.amount)}`} width={240} height={240} /> : <span className="c-muted">Menyiapkan kode…</span>}
        </div>
      )}
      <div className="c-qris-side" aria-live="polite">
        {expired ? (
          <>
            <strong>Kode kedaluwarsa</strong>
            <p className="c-muted">Tekan Cek status dulu: tamu mungkin sudah membayar. Kalau belum, buat kode baru.</p>
          </>
        ) : qris.status === "pending" ? (
          <>
            <strong className="c-qris-wait">Menunggu tamu membayar {rupiah(qris.amount)}</strong>
            <p className="c-muted">Tunjukkan layar ini ke tamu, atau putar tablet. Status lunas hanya dari konfirmasi penyedia pembayaran, bukan dari layar tamu.</p>
            {mmss ? <p className="c-muted">Kode berlaku 15 menit · sisa {mmss}</p> : null}
          </>
        ) : (
          <>
            <strong>QRIS {qris.status === "cancelled" ? "dibatalkan" : "gagal"}</strong>
            <p className="c-muted">Buat kode baru atau pakai cara bayar lain.</p>
          </>
        )}
        <div className="c-qris-actions">
          {expired || qris.status !== "pending" ? (
            <button type="button" className="c-btn c-btn-ghost" disabled={busy} onClick={onNew}>
              Buat kode baru
            </button>
          ) : null}
          <button type="button" className="c-btn c-btn-ghost" disabled={busy} onClick={onLeave}>
            Ganti cara bayar
          </button>
        </div>
      </div>
    </div>
  );
}

export interface ReceiptState {
  printError: string | null;
  printSkipped: boolean;
  /** The server could not say yet (a QRIS a moment after settlement). */
  printPending: boolean;
  /** When the server will decide (`printPendingUntil`, ISO); the sheet asks again just after it. */
  pendingUntil: string | null;
}

type ReceiptAnswer = { printError?: string | null; printSkipped?: "takeaway_receipt_off"; printPending?: true; printPendingUntil?: string };

/** How long to wait before asking again about a pending receipt: just past the server's deadline. */
export function receiptRecheckDelay(pendingUntil: string | null, now: number): number {
  const until = pendingUntil ? Date.parse(pendingUntil) : NaN;
  // No deadline (an older server): the shortest wait; a pending answer just schedules the next read.
  if (Number.isNaN(until)) return RECEIPT_RECHECK_MIN_MS;
  // The deadline is the server's; a tablet clock that already reads past it may be running fast. Back off to
  // the retry pace, so the reads cross the server's window instead of all landing inside it (review 5567198814 of #369).
  if (until - now <= 0) return RECEIPT_RETRY_MS;
  return Math.max(RECEIPT_RECHECK_MIN_MS, until - now + RECEIPT_RECHECK_MARGIN_MS);
}

/**
 * What became of the receipt, on the "Lunas" screen. A QRIS answer may not know yet (`printPending`):
 * the note says it is being sent and asks the server again just after the deadline the server gave
 * (`printPendingUntil`), so the window lives only on the server. A read that does not get through is
 * tried again a few seconds later; after a few reads the note says it could not check and offers
 * "Cek lagi". It never says "dikirim" from an answer that did not look (reviews of #358).
 */
export function ReceiptNote({
  initial,
  qris,
  recheck,
}: {
  initial: ReceiptState;
  qris: boolean;
  recheck?: () => Promise<ReceiptAnswer>;
}) {
  // `retrying`: the last read did not get through, so the sheet is asking again (not "sedang dikirim").
  const [state, setState] = useState<ReceiptState & { unknown?: boolean; retrying?: boolean }>(initial);
  /** When to ask next, and how many reads are left; null when nothing is waiting. */
  const [next, setNext] = useState<{ wait: number; left: number } | null>(() =>
    initial.printPending && recheck ? { wait: receiptRecheckDelay(initial.pendingUntil, Date.now()), left: RECEIPT_READS } : null,
  );
  // The sheet rebuilds `recheck` on every render; the timer below must not restart for that.
  const recheckRef = useRef(recheck);
  useEffect(() => {
    recheckRef.current = recheck;
  });

  useEffect(() => {
    if (!next || !recheckRef.current) return;
    let live = true;
    const read = recheckRef.current;
    const timer = window.setTimeout(() => {
      const left = next.left - 1;
      const giveUp = () => {
        setState((s) => ({ ...s, printPending: false, pendingUntil: null, unknown: true, retrying: false }));
        setNext(null);
      };
      read()
        .then((answer) => {
          if (!live) return;
          if (!answer.printPending) {
            setState({ printError: answer.printError ?? null, printSkipped: answer.printSkipped === "takeaway_receipt_off", printPending: false, pendingUntil: null });
            setNext(null);
          } else if (left > 0) {
            setState((s) => ({ ...s, retrying: false }));
            setNext({ wait: receiptRecheckDelay(answer.printPendingUntil ?? null, Date.now()), left });
          } else giveUp();
        })
        .catch(() => {
          if (!live) return;
          if (left > 0) {
            setState((s) => ({ ...s, retrying: true }));
            setNext({ wait: RECEIPT_RETRY_MS, left });
          } else giveUp();
        });
    }, next.wait);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [next]);

  const paidBy = qris ? "QRIS lunas, sudah dikonfirmasi. " : "";
  if (state.printError) {
    return (
      <p className="c-error" role="alert">
        Struk tidak tercetak: {state.printError} Cetak dari menu Pesanan setelah printer siap.
      </p>
    );
  }
  if (state.printSkipped) return <p>Struk bawa pulang tidak dicetak, sesuai pengaturan toko. Kalau tamu minta, cetak dari menu Pesanan.</p>;
  // Asking again after a read that did not get through, or after "Cek lagi": the server has not said "sedang dikirim".
  if (state.retrying || (state.unknown && next)) return <p aria-live="polite">{paidBy}Status struk belum terbaca. Dicek lagi sebentar.</p>;
  if (state.printPending) return <p aria-live="polite">{paidBy}Struk sedang dikirim ke printer.</p>;
  if (state.unknown) {
    return (
      <p>
        {paidBy}Status struk belum bisa dicek. Kalau struk tidak keluar, cetak dari menu Pesanan.{" "}
        {recheck ? (
          <button type="button" className="c-btn c-btn-ghost" onClick={() => setNext({ wait: 0, left: 1 })}>
            Cek lagi
          </button>
        ) : null}
      </p>
    );
  }
  return <p>{paidBy}Struk dikirim ke printer kasir.</p>;
}
