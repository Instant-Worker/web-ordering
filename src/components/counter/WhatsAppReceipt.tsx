"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CounterApiError, newUuid } from "@/lib/counter/api";
import { orderPhoneReceipt, receiptField, receiptFieldStart, type ReceiptOutcome, type ReceiptRefusal } from "@/lib/counter/receipt";
import { useCounter } from "./CounterProvider";

/**
 * "Kirim struk ke WA (no. HP)" under Lunas (#402): the number the cart already has, or one typed now,
 * and one tap. The same number collects the order's points. Without WhatsApp it only saves the number.
 */
export function WhatsAppReceipt({ orderId, initialPhone, orderPhone = null }: { orderId: string; initialPhone: string | null; orderPhone?: string | null }) {
  const { client, online } = useCounter();
  const [other, setOther] = useState(false);
  // The number on the order now, masked: "Pelanggan" may have put a proven member's number on it while
  // paying, so the one the sheet opened with is only the first guess (#606).
  const [current, setCurrent] = useState(orderPhone);
  useEffect(() => {
    if (initialPhone || !online) return;
    let live = true;
    client
      .get<{ customerPhoneMasked?: string | null }>(`orders/${orderId}`)
      .then((order) => {
        if (live && order.customerPhoneMasked !== undefined) setCurrent(order.customerPhoneMasked);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [client, orderId, initialPhone, online]);
  // Paid from Pesanan (#606): the number already on the order, masked, in one tap; "Nomor lain" types one.
  if (current && !initialPhone && !other) return <OrderPhoneReceipt orderId={orderId} masked={current} onOther={() => setOther(true)} />;
  return <TypedReceipt orderId={orderId} initialPhone={initialPhone} focus={other} />;
}

function OrderPhoneReceipt({ orderId, masked, onOther }: { orderId: string; masked: string; onOther: () => void }) {
  const { snapshot, client, online } = useCounter();
  const available = snapshot?.whatsappReceipt?.available ?? false;
  const [outcome, setOutcome] = useState<ReceiptOutcome | undefined>(undefined);
  const [reason, setReason] = useState<ReceiptRefusal | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const id = useId();
  const field = orderPhoneReceipt({ masked, available, online, outcome, reason });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (field.disabled || busy) return;
    key.current ??= newUuid();
    setBusy(true);
    setError(null);
    setReason(undefined);
    try {
      const answer = await client.send<{ phone: string; receipt: ReceiptOutcome }>("POST", `orders/${orderId}/receipt`, { orderPhone: true }, key.current);
      setOutcome(answer.receipt);
      if (answer.receipt === "failed") key.current = null;
    } catch (e) {
      if (e instanceof CounterApiError && !e.isNetwork) {
        setError(e.message);
        const reason = e.details?.reason;
        if (typeof reason === "string") setReason(reason as ReceiptRefusal);
      } else {
        setError("Belum terkirim. Periksa internet lalu tekan lagi.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="c-wa-receipt" onSubmit={submit} aria-labelledby={`${id}-label`}>
      <p className="c-wa-receipt-label" id={`${id}-label`}>
        Kirim struk ke WA (no. HP)
      </p>
      <div className="c-wa-receipt-row">
        <span className="c-wa-receipt-phone">Nomor di pesanan: {masked}</span>
        <button type="submit" className="c-btn c-btn-ghost" disabled={field.disabled || busy} aria-describedby={`${id}-note`}>
          Kirim
        </button>
        <button type="button" className="c-btn c-btn-ghost" onClick={onOther}>
          Nomor lain
        </button>
      </div>
      <p id={`${id}-note`} className={error ? "c-field-error" : "c-wa-receipt-note"} role="status" aria-live="polite">
        {error ?? field.note ?? (available ? "" : "Struk WA belum aktif. Nomor sudah dicatat di pesanan untuk poin.")}
      </p>
    </form>
  );
}

function TypedReceipt({ orderId, initialPhone, focus }: { orderId: string; initialPhone: string | null; focus: boolean }) {
  const { snapshot, client, online } = useCounter();
  const available = snapshot?.whatsappReceipt?.available ?? false;
  const [typed, setTyped] = useState(() => receiptFieldStart(initialPhone));
  // The server's answer per number this screen sent to, so going back to one shows what happened to it.
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, ReceiptOutcome>>(new Map());
  const [reasons, setReasons] = useState<ReadonlyMap<string, ReceiptRefusal>>(new Map());
  // The numbers the order kept its own over (proved by the guest, or already earned): the note says so.
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per number: a retry after a lost answer never queues a second receipt.
  const key = useRef<{ phone: string; id: string } | null>(null);
  const id = useId();
  // After "Nomor lain", the field takes the focus so the cashier types straight away.
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus) input.current?.focus();
  }, [focus]);
  const typedPhone = receiptField({ typed, available, online }).phone;
  // The answer is shown only while the field holds the number it was for.
  const field = receiptField({
    typed,
    available,
    online,
    outcome: typedPhone ? outcomes.get(typedPhone) : undefined,
    reason: typedPhone ? reasons.get(typedPhone) : undefined,
    numberKept: typedPhone ? kept.has(typedPhone) : false,
  });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!field.phone || busy) return;
    if (key.current?.phone !== field.phone) key.current = { phone: field.phone, id: newUuid() };
    setBusy(true);
    setError(null);
    try {
      const answer = await client.send<{ phone: string; receipt: ReceiptOutcome; numberKept?: boolean }>("POST", `orders/${orderId}/receipt`, { phone: field.phone }, key.current.id);
      setOutcomes((current) => new Map(current).set(answer.phone, answer.receipt));
      if (answer.numberKept) setKept((current) => new Set(current).add(answer.phone));
      // A failed try is a stored answer under its key: the next tap needs a new one to reach the server.
      if (answer.receipt === "failed") key.current = null;
    } catch (e) {
      if (e instanceof CounterApiError && !e.isNetwork) {
        setError(e.message);
        const reason = e.details?.reason;
        const sentTo = field.phone;
        if (typeof reason === "string") setReasons((current) => new Map(current).set(sentTo, reason as ReceiptRefusal));
      } else {
        setError("Belum terkirim. Periksa internet lalu tekan lagi.");
      }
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
          ref={input}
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
