"use client";

import { ServingSpinner } from "@/components/motion/ServingLoader";
import { useState } from "react";
import type { OrderItemView, OrderView } from "@/lib/counter/types";
import { useApproval } from "./ApprovalSheet";
import { useCounter } from "./CounterProvider";
import { Sheet } from "./Sheet";
import { useBusy } from "./useBusy";
import { lineAmount, rupiah } from "./format";

/*
 * Batalkan item (void) for one line (#157, #158, design vd-1 and vd-2): how many of it ("1 dari 2"), a
 * reason from chips or typed, whether the kitchen made it once the ticket went out, and on a paid order
 * how the money goes back. The manager's PIN is asked when the server says so (ApprovalSheet).
 */

export const VOID_REASONS = ["Tamu berubah pikiran", "Salah input", "Terlalu lama", "Rasa / kualitas", "Bahan habis"] as const;
export const CANCEL_REASONS = ["Tamu tidak jadi", "Salah input", "Menu habis", "Terlalu lama"] as const;
const OTHER = "Lainnya";

/** Reason chips with "Lainnya" opening a text field; `value` is the reason to send, or "" while none is chosen. */
export function ReasonPicker({ reasons, label, onChange }: { reasons: readonly string[]; label: string; onChange: (reason: string) => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [other, setOther] = useState("");
  const choose = (reason: string) => {
    setPicked(reason);
    onChange(reason === OTHER ? other.trim() : reason);
  };
  return (
    <fieldset className="c-reasons">
      <legend>{label}</legend>
      <div className="c-reason-chips" role="radiogroup" aria-label={label}>
        {[...reasons, OTHER].map((reason) => (
          <button key={reason} type="button" role="radio" aria-checked={picked === reason} className="c-reason" onClick={() => choose(reason)}>
            {reason === OTHER ? "Lainnya (tulis)" : reason}
          </button>
        ))}
      </div>
      {picked === OTHER ? (
        <label className="c-field">
          <span>Tulis alasannya</span>
          <input
            className="c-input"
            value={other}
            maxLength={200}
            data-autofocus
            onChange={(e) => {
              setOther(e.target.value);
              onChange(e.target.value.trim());
            }}
          />
        </label>
      ) : null}
    </fieldset>
  );
}

/**
 * Was the food made? Asked, with nothing preselected, once the kitchen ticket went out (#158). A cancel
 * asks it per line (`item`), since one dish can be made while another is still queued.
 */
export function WastedPicker({ value, onChange, item }: { value: boolean | null; onChange: (wasted: boolean) => void; item?: string }) {
  return (
    <fieldset className="c-reasons">
      <legend>{item ? `${item}: sudah dibuat?` : "Dapur sudah menerima tiketnya. Sudah dibuat?"}</legend>
      <div className="c-methods c-choices" role="radiogroup" aria-label={item ? `${item}: sudah dibuat?` : "Sudah dibuat?"}>
        <button type="button" role="radio" aria-checked={value === true} className="c-option" onClick={() => onChange(true)}>
          <span className="c-option-name">Sudah dibuat, bahan terbuang</span>
          <span className="c-option-price">Dicatat sebagai terbuang, tidak kembali ke stok</span>
        </button>
        <button type="button" role="radio" aria-checked={value === false} className="c-option" onClick={() => onChange(false)}>
          <span className="c-option-name">Belum dibuat</span>
          <span className="c-option-price">Bahan dan stok kembali</span>
        </button>
      </div>
    </fieldset>
  );
}

const METHOD_NAME: Record<string, string> = { qris: "QRIS", cash_at_counter: "Tunai" };

/** Money already taken for the order and not given back, by method, newest first. */
export function keptByMethod(order: Pick<OrderView, "payments" | "refunds">): { method: string; kept: number }[] {
  const back = new Map<string, number>();
  for (const r of order.refunds ?? []) back.set(r.paymentId, (back.get(r.paymentId) ?? 0) + r.amount);
  return order.payments
    .filter((p) => p.status === "paid")
    .map((p) => ({ method: p.method, kept: p.kept ?? p.amount - (back.get(p.id) ?? 0) }))
    .filter((p) => p.kept > 0)
    .reverse();
}

/**
 * What voiding `amount` of lines releases from the order's total: the lines and their share of every
 * charge added on top (tax, service), which scale with the subtotal (review of #236). Approximate when a
 * charge does not scale (a fixed fee) or a discount changes the base; the notice after the change
 * states the exact refund.
 */
export function releasedBy(order: Pick<OrderView, "subtotal" | "charges">, amount: number): number {
  const added = order.charges.filter((c) => !c.isInclusive).reduce((sum, c) => sum + c.amount, 0);
  return order.subtotal > 0 ? amount + Math.round((amount * added) / order.subtotal) : amount;
}

/**
 * What a change that lowers the order's total by `released` would give back: what the payments keep
 * less what the order (or its bill) would still owe (review of #236). Zero on an order that still
 * owes more than was paid, so the sheet promises no refund the server will not make.
 */
export function moneyBack(order: Pick<OrderView, "payments" | "refunds" | "grandTotal" | "keptTotal" | "owedTotal">, released: number): number {
  const kept = order.keptTotal ?? keptByMethod(order).reduce((sum, p) => sum + p.kept, 0);
  const owed = Math.max((order.owedTotal ?? order.grandTotal) - released, 0);
  return Math.max(kept - owed, 0);
}

/**
 * What the void sheet will do with `amount` of lines: the money it gives back (the line, its share of
 * tax and service, less what the order or its bill still owes) and the button that says so.
 */
export function voidDecision(order: Pick<OrderView, "subtotal" | "charges" | "payments" | "refunds" | "grandTotal" | "keptTotal" | "owedTotal">, amount: number, qty: number) {
  const back = moneyBack(order, releasedBy(order, amount));
  return { back, label: back > 0 ? "Batalkan dan kembalikan uang" : `Batalkan ${qty} item` };
}

/**
 * "Kembalikan uang": how much goes back and how, said before the PIN (design vd-2; QA round 1 asked
 * for the amount; QRIS and cards by hand in Studio). `amount` is the sheet's estimate; the notice after
 * the change states the exact refund.
 */
export function RefundNote({ order, names, amount }: { order: Pick<OrderView, "payments" | "refunds">; names: Record<string, string>; amount: number }) {
  const kept = keptByMethod(order);
  if (kept.length === 0) return null;
  const cash = kept.some((p) => p.method === "cash_at_counter");
  const other = [...new Set(kept.filter((p) => p.method !== "cash_at_counter").map((p) => names[p.method] ?? METHOD_NAME[p.method] ?? p.method))];
  return (
    <div className="c-alert c-alert-decision" role="note">
      <h3>Pesanan ini sudah dibayar: {rupiah(amount)} dikembalikan</h3>
      <p>
        Selisih total dikembalikan sesuai struk, pajak dan biaya ikut, mulai dari pembayaran terakhir.
        {cash ? " Tunai dari laci kasir: langsung selesai, kas shift ini berkurang sebesar itu." : ""}
        {other.length ? ` ${other.join(" dan ")}: diproses pemilik di Studio › Pembayaran › Refund menunggu.` : ""} Butuh PIN manajer.
      </p>
    </div>
  );
}

/** What a void or cancel gave back, for the notice after it. */
export function refundNotice(refunds: readonly { amount: number; status: string }[]): string {
  const cash = refunds.filter((r) => r.status === "succeeded").reduce((sum, r) => sum + r.amount, 0);
  const pending = refunds.filter((r) => r.status === "pending").reduce((sum, r) => sum + r.amount, 0);
  return [cash ? ` Kembalikan ${rupiah(cash)} tunai ke tamu.` : "", pending ? ` ${rupiah(pending)} menunggu di Refund menunggu Studio.` : ""].join("");
}

/**
 * The notice after "Batalkan dan kembalikan uang": only what this cancel gave back (`refundsGiven`),
 * never the order's earlier refunds, which `refunds` also lists (#426). A server from before the field
 * names no amount rather than a wrong one.
 */
export function cancelRefundNotice(result: { refundsGiven?: readonly { amount: number; status: string }[] }): string {
  return refundNotice(result.refundsGiven ?? []);
}

export function VoidSheet({
  order,
  where,
  item,
  onClose,
  onDone,
}: {
  order: OrderView;
  /** "Meja 3" or "Bawa pulang", for the sheet's subtitle. */
  where: string;
  item: OrderItemView;
  onClose: () => void;
  onDone: () => void;
}) {
  const { client, notify, syncPrints, snapshot } = useCounter();
  const [reason, setReason] = useState("");
  const [qty, setQty] = useState(1);
  const [wasted, setWasted] = useState<boolean | null>(null);
  const { busy, guard } = useBusy();
  const approval = useApproval();
  const amount = Math.round((lineAmount(item) * qty) / item.qty);
  const sent = Boolean(item.sentToKitchen);
  const decision = voidDecision(order, amount, qty);
  const paid = decision.back > 0;
  const names = Object.fromEntries((snapshot?.paymentMethods ?? []).map((m) => [m.code, m.name]));
  const ready = Boolean(reason) && (!sent || wasted !== null);

  async function submit() {
    const lines = [{ itemId: item.id, qty }];
    const body = { lines, reason, ...(sent ? { wasted } : {}) };
    const done = await guard(() =>
      approval.run({ action: "void", orderId: order.id, reason, lines, summary: `Batalkan ${qty}× ${item.name} · ${where}${paid ? ` · kembalikan ${rupiah(decision.back)}` : ""}` }, (approvalId) =>
        client.send<{ refunds?: { amount: number; status: string }[] }>("POST", `orders/${order.id}/void`, { ...body, ...(approvalId ? { approvalId } : {}) }),
      ),
    );
    if (done === undefined) return;
    notify("success", `${qty}× ${item.name} dibatalkan.${refundNotice(done.refunds ?? [])}`);
    void syncPrints().catch(() => undefined);
    onDone();
  }

  if (approval.sheet) return approval.sheet;
  return (
    <Sheet
      title="Batalkan item"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="c-btn c-btn-ghost" onClick={onClose}>
            Kembali
          </button>
          <button type="button" className="c-btn c-btn-danger c-btn-xl" disabled={busy || !ready} onClick={() => void submit()}>
            {busy ? <ServingSpinner /> : null}
            {decision.label}
          </button>
        </>
      }
    >
      <p className="c-void-head">
        <span>{where}</span>
        <strong>
          {item.qty}× {item.name}
        </strong>
        <span>
          {rupiah(amount)}.{sent ? " Dapur menerima tiket batal." : ""}
        </span>
      </p>
      {item.qty > 1 ? (
        <div className="c-field">
          <span id="void-qty">Jumlah dibatalkan</span>
          <div className="c-stepper c-stepper-inline" role="group" aria-labelledby="void-qty">
            <button type="button" onClick={() => setQty(Math.max(1, qty - 1))} aria-label="Kurangi jumlah" disabled={qty <= 1}>
              −
            </button>
            <output aria-live="polite">
              {qty} dari {item.qty}
            </output>
            <button type="button" onClick={() => setQty(Math.min(item.qty, qty + 1))} aria-label="Tambah jumlah" disabled={qty >= item.qty}>
              +
            </button>
          </div>
        </div>
      ) : null}
      <ReasonPicker reasons={VOID_REASONS} label="Alasan" onChange={setReason} />
      {sent ? <WastedPicker value={wasted} onChange={setWasted} /> : null}
      {paid ? <RefundNote order={order} names={names} amount={decision.back} /> : null}
    </Sheet>
  );
}
