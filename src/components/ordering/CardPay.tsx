"use client";

import { useRef, useState } from "react";
import { CARD_FIELDS, type CardField } from "@/lib/payments/card";
import { useOrder } from "./OrderProvider";

/*
 * The card form of a card payment (PAY-14). What the guest types lives in this component's state for one send, goes to the
 * order's card route over HTTPS, and is cleared the moment the answer comes back. It is never put in the URL, storage, the
 * cart or a log; the fields switch autocomplete off so a browser does not save a card number or CVV.
 */

const EMPTY = Object.fromEntries(CARD_FIELDS.map((f) => [f, f === "country" ? "ID" : ""])) as Record<CardField, string>;

const CARD_ROWS: { field: CardField; inputMode?: "numeric" | "email" | "tel"; type?: string; max: number; half?: boolean }[] = [
  { field: "number", inputMode: "numeric", max: 23 },
  { field: "expiry", inputMode: "numeric", max: 7, half: true },
  { field: "cvv", inputMode: "numeric", max: 4, half: true },
  { field: "holderName", max: 100 },
];
const BILLING_ROWS: { field: CardField; inputMode?: "email" | "tel"; max: number; autoComplete: string; half?: boolean }[] = [
  { field: "email", inputMode: "email", max: 200, autoComplete: "email" },
  { field: "phone", inputMode: "tel", max: 20, autoComplete: "tel" },
  { field: "address", max: 200, autoComplete: "street-address" },
  { field: "city", max: 100, autoComplete: "address-level2", half: true },
  { field: "state", max: 100, autoComplete: "address-level1", half: true },
  { field: "postalCode", max: 12, autoComplete: "postal-code", half: true },
  { field: "country", max: 2, autoComplete: "country", half: true },
];

/** What the status page shows for a card payment, from the payment's token: the form, a bank check to open, or "being checked". */
export function CardPay({ orderId, token, redirectUrl, total, onSent }: { orderId: string; token: string; redirectUrl: string | null; total: string; onSent: () => void }) {
  const { tenant, copy } = useOrder();
  const words = copy.cardPay;
  const [values, setValues] = useState<Record<CardField, string>>(EMPTY);
  const [bad, setBad] = useState<CardField | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const refs = useRef<Partial<Record<CardField, HTMLInputElement | null>>>({});

  if (token !== "card") {
    // The gateway has the card. A bank page may wait for the guest; otherwise the server is checking.
    return (
      <section className="card-pay" aria-label={words.title}>
        {redirectUrl?.startsWith("https://") ? (
          <>
            <p>{words.verifyBody}</p>
            <a className="primary-button" href={redirectUrl}>{words.verify}</a>
          </>
        ) : (
          <p role="status">{words.processing}</p>
        )}
      </section>
    );
  }

  const set = (field: CardField, value: string) => {
    setValues((current) => ({ ...current, [field]: value }));
    if (bad === field) setBad(null);
  };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (sending) return;
    setSending(true);
    setProblem(null);
    setBad(null);
    try {
      const response = await fetch(`/order/${encodeURIComponent(tenant.slug)}/orders/${encodeURIComponent(orderId)}/card`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(values),
        cache: "no-store",
        credentials: "same-origin",
      });
      const answer = (await response.json().catch(() => null)) as { redirectUrl?: string | null; error?: { code?: string; field?: CardField } } | null;
      if (response.ok) {
        // Whatever the answer, the card is gone from this page.
        setValues(EMPTY);
        if (answer?.redirectUrl?.startsWith("https://")) {
          window.location.assign(answer.redirectUrl);
          return;
        }
        onSent();
        return;
      }
      const code = answer?.error?.code;
      if (code === "invalid_card" && answer?.error?.field && (CARD_FIELDS as readonly string[]).includes(answer.error.field)) {
        setBad(answer.error.field);
        refs.current[answer.error.field]?.focus();
      } else if (code === "card_refused") {
        // The number and CVV are cleared; the guest may try another card.
        setValues((current) => ({ ...current, number: "", cvv: "", expiry: "" }));
        setProblem(words.refused);
      } else if (code === "rate_limited") {
        setProblem(words.tooMany);
      } else if (code === "not_waiting_for_card") {
        onSent();
      } else {
        setProblem(words.unavailable);
      }
    } catch {
      setProblem(words.unavailable);
    } finally {
      setSending(false);
    }
  }

  const input = (field: CardField, row: { inputMode?: "numeric" | "email" | "tel"; max: number; autoComplete?: string; half?: boolean }, secret: boolean) => (
    <label className={row.half ? "card-pay__field card-pay__field--half" : "card-pay__field"} key={field}>
      <span>{words[field]}</span>
      <input
        ref={(node) => { refs.current[field] = node; }}
        value={values[field]}
        onChange={(event) => set(field, event.target.value)}
        maxLength={row.max}
        inputMode={row.inputMode}
        // Browsers must not offer to save a card number, an expiry or a CVV.
        autoComplete={secret ? "off" : row.autoComplete}
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        required
        aria-invalid={bad === field}
        aria-describedby={bad === field ? `card-error-${field}` : undefined}
      />
      {bad === field ? <small id={`card-error-${field}`} role="alert">{words.errors[field]}</small> : null}
    </label>
  );

  return (
    <form className="card-pay" onSubmit={submit} aria-label={words.title} noValidate>
      <h2 className="card-pay__title">{words.title}</h2>
      <p>{words.lead}</p>
      <fieldset disabled={sending}>
        <legend>{words.cardSection}</legend>
        {CARD_ROWS.map((row) => input(row.field, row, row.field !== "holderName"))}
      </fieldset>
      <fieldset disabled={sending}>
        <legend>{words.billingSection}</legend>
        <p className="card-pay__note">{words.billingNote}</p>
        {BILLING_ROWS.map((row) => input(row.field, row, false))}
      </fieldset>
      {problem ? <p className="checkout-alert" role="alert">{problem}</p> : null}
      <button className="primary-button" type="submit" disabled={sending} aria-busy={sending}>{sending ? words.sending : words.submit(total)}</button>
    </form>
  );
}
