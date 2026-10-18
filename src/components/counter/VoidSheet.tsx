"use client";

import { ServingSpinner } from "@/components/motion/ServingLoader";
import { useState } from "react";
import type { OrderItemView } from "@/lib/counter/types";
import { useCounter } from "./CounterProvider";
import { Sheet } from "./Sheet";
import { useBusy } from "./useBusy";
import { lineAmount, rupiah } from "./format";

/* Batalkan item (void) for one line of an unpaid order (#157, design vd-1): a reason from chips, or typed. */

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

export function VoidSheet({
  orderId,
  where,
  item,
  onClose,
  onDone,
}: {
  orderId: string;
  /** "Meja 3" or "Bawa pulang", for the sheet's subtitle. */
  where: string;
  item: OrderItemView;
  onClose: () => void;
  onDone: () => void;
}) {
  const { client, attempt, notify, syncPrints } = useCounter();
  const [reason, setReason] = useState("");
  const { busy, guard } = useBusy();
  const amount = lineAmount(item);

  async function submit() {
    const done = await guard(() => attempt(() => client.send("POST", `orders/${orderId}/void`, { itemIds: [item.id], reason })));
    if (done === undefined) return;
    notify("success", `${item.name} dibatalkan. Total turun ${rupiah(amount)}.`);
    void syncPrints().catch(() => undefined);
    onDone();
  }

  return (
    <Sheet
      title="Batalkan item"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="c-btn c-btn-ghost" onClick={onClose}>
            Kembali
          </button>
          <button type="button" className="c-btn c-btn-danger c-btn-xl" disabled={busy || !reason} onClick={() => void submit()}>
            {busy ? <ServingSpinner /> : null}
            Batalkan item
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
          {item.qty > 1 ? `Membatalkan ${item.qty} porsi, ${rupiah(amount)}.` : `${rupiah(amount)}.`} Dapur menerima tiket batal kalau tiketnya sudah tercetak.
        </span>
      </p>
      <ReasonPicker reasons={VOID_REASONS} label="Alasan" onChange={setReason} />
    </Sheet>
  );
}
