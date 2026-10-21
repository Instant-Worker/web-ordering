"use client";

import { useId, useRef, useState } from "react";
import { CounterApiError, newUuid } from "@/lib/counter/api";
import { receiptField, receiptFieldStart, type ReceiptOutcome } from "@/lib/counter/receipt";
import { useCounter } from "./CounterProvider";

/**
 * "Kirim struk ke WA (no. HP)" under Lunas (#402): the number the cart already has, or one typed now,
 * and one tap. The same number collects the order's points. Without WhatsApp it only saves the number.
 */
export function WhatsAppReceipt({ orderId, initialPhone }: { orderId: string; initialPhone: string | null }) {
  const { snapshot, client, online } = useCounter();
  const available = snapshot?.whatsappReceipt?.available ?? false;
  const [typed, setTyped] = useState(() => receiptFieldStart(initialPhone));
  // The server's answer per number this screen sent to, so going back to one shows what happened to it.
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, ReceiptOutcome>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per number: a retry after a lost answer never queues a second receipt.
  const key = useRef<{ phone: string; id: string } | null>(null);
  const id = useId();
  const typedPhone = receiptField({ typed, available, online }).phone;
  // The answer is shown only while the field holds the number it was for.
  const field = receiptField({ typed, available, online, outcome: typedPhone ? outcomes.get(typedPhone) : undefined });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!field.phone || busy) return;
    if (key.current?.phone !== field.phone) key.current = { phone: field.phone, id: newUuid() };
    setBusy(true);
    setError(null);
    try {
      const answer = await client.send<{ phone: string; receipt: ReceiptOutcome }>("POST", `orders/${orderId}/receipt`, { phone: field.phone }, key.current.id);
      setOutcomes((current) => new Map(current).set(answer.phone, answer.receipt));
      // A failed try is a stored answer under its key: the next tap needs a new one to reach the server.
      if (answer.receipt === "failed") key.current = null;
    } catch (e) {
      setError(e instanceof CounterApiError && !e.isNetwork ? e.message : "Belum terkirim. Periksa internet lalu tekan lagi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="c-wa-receipt" onSubmit={submit}>
      <label className="c-wa-receipt-label" htmlFor={`${id}-phone`}>
        Kirim struk ke WA (no. HP)
      </label>
      <div className="c-wa-receipt-row">
        <input
          id={`${id}-phone`}
          className="c-input"
          type="tel"
          inputMode="tel"
          autoComplete="off"
          maxLength={20}
          value={typed}
          placeholder="0812 3456 7890"
          onChange={(e) => setTyped(e.target.value)}
          aria-invalid={field.invalid || undefined}
          aria-describedby={`${id}-note`}
        />
        <button type="submit" className="c-btn c-btn-ghost" disabled={field.disabled || busy}>
          {field.button}
        </button>
      </div>
      <p id={`${id}-note`} className={field.invalid || error ? "c-field-error" : "c-wa-receipt-note"} role="status" aria-live="polite">
        {field.invalid ? "Nomor HP belum benar, misalnya 0812 3456 7890." : (error ?? field.note ?? "")}
      </p>
    </form>
  );
}
