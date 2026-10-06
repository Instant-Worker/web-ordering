"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type CSSProperties, type FormEvent } from "react";
import { AlertCircle, ArrowLeft, CalendarX, Minus, Plus } from "lucide-react";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import { dayParts, formatMinutes, reservationCopy } from "@/lib/ordering/reservation-copy";
import type { ReservationPage } from "@/server/reservations/book";
import { LanguageToggle } from "./OrderControls";
import { useOrder } from "./OrderProvider";

/**
 * Booking a table: party size, date and time first (each change asks the server again, so the times
 * shown are the ones it will accept), then a name and phone number. A full time stays visible but
 * cannot be picked. One-hand layout with the button in the bottom dock.
 */
export function ReservationExperience({ data }: { data: ReservationPage }) {
  const { tenant, locale } = useOrder();
  const text = reservationCopy(locale);
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const base = `/order/${encodeURIComponent(tenant.slug)}/reservation`;
  const menuHref = `/order/${encodeURIComponent(tenant.slug)}?store=${encodeURIComponent(data.store.code)}`;

  const viewKey = `${data.date}|${data.party}`;
  const [picked, setPicked] = useState<{ key: string; time: string } | null>(null);
  const time = picked?.key === viewKey && data.times.some((t) => t.time === picked.time && t.available) ? picked.time : null;
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  // One key per visit to this form: pressing book again after a dropped connection never books twice.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<"name" | "phone" | null>(null);

  const show = (next: { date?: string | null; party?: number }) => {
    const query = new URLSearchParams({ store: data.store.code });
    const date = next.date === undefined ? data.date : next.date;
    if (date) query.set("date", date);
    query.set("party", String(next.party ?? data.party));
    setError(null);
    startTransition(() => router.replace(`${base}?${query}`, { scroll: false }));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!time || !data.date || sending) return;
    if (!name.trim()) {
      setFieldError("name");
      return;
    }
    setSending(true);
    setError(null);
    setFieldError(null);
    try {
      const response = await fetch(`${base}/book`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ storeCode: data.store.code, date: data.date, time, partySize: data.party, name, phone, idempotencyKey }),
      });
      const body = (await response.json().catch(() => null)) as { token?: string; error?: { code?: string; details?: { field?: string } } } | null;
      if (response.ok && body?.token) {
        router.push(`${base}/${body.token}?new=1`);
        return;
      }
      const code = body?.error?.code ?? "other";
      const field = body?.error?.details?.field;
      if (field === "name" || field === "phone") setFieldError(field);
      setError(field === "phone" ? text.phoneInvalid : (text.errors[code] ?? text.errors.other));
      if (code === "unavailable") startTransition(() => router.refresh());
    } catch {
      setError(text.errors.network);
    }
    setSending(false);
  };

  const header = (
    <header className="page-header">
      <Link className="icon-button icon-button--plain" href={menuHref} aria-label={text.backToMenu}>
        <ArrowLeft size={22} aria-hidden="true" />
      </Link>
      <h1>{text.title}</h1>
      <LanguageToggle />
    </header>
  );

  if (!data.enabled) {
    return (
      <div className="checkout-screen reservation-screen">
        {header}
        <section className="checkout-section reservation-closed" aria-labelledby="reservation-closed-heading">
          <CalendarX size={28} aria-hidden="true" />
          <h2 id="reservation-closed-heading">{text.closedTitle}</h2>
          <p>{text.closedBody}</p>
          <Link className="secondary-button" href={menuHref}>
            {text.backToMenu}
          </Link>
        </section>
      </div>
    );
  }

  const duration = formatMinutes(data.durationMinutes, locale);
  const terms = data.cancelBeforeMinutes > 0 ? text.terms(duration, formatMinutes(data.cancelBeforeMinutes, locale)) : text.termsNoCancelWindow(duration);

  return (
    <div className="checkout-screen reservation-screen">
      {header}
      <p className="reservation-store">{data.store.name}</p>
      <form onSubmit={submit} noValidate>
        <section className="checkout-section" aria-labelledby="reservation-party-heading">
          <h2 id="reservation-party-heading" className="reservation-heading">
            {text.partyHeading}
          </h2>
          <div className="reservation-stepper">
            <button type="button" className="icon-button" onClick={() => show({ party: data.party - 1 })} disabled={data.party <= 1 || pending} aria-label={text.fewer}>
              <Minus size={20} aria-hidden="true" />
            </button>
            <output className="reservation-stepper__value" aria-live="polite">
              {text.people(data.party)}
            </output>
            <button
              type="button"
              className="icon-button"
              onClick={() => show({ party: data.party + 1 })}
              disabled={data.party >= data.maxPartySize || pending}
              aria-label={text.more}
            >
              <Plus size={20} aria-hidden="true" />
            </button>
          </div>
          <p className="reservation-hint">{text.partyLimit(data.maxPartySize)}</p>
          {data.refused === "party" ? (
            <p className="checkout-alert checkout-alert--notice" role="status">
              <AlertCircle size={17} aria-hidden="true" />
              {text.refusedParty(data.maxPartySize)}
            </p>
          ) : null}
        </section>

        <section className="checkout-section" aria-labelledby="reservation-date-heading">
          <h2 id="reservation-date-heading" className="reservation-heading">
            {text.dateHeading}
          </h2>
          <ul className="reservation-dates" aria-label={text.datesLabel}>
            {data.dates.map((day, index) => {
              const parts = dayParts(day.date, locale);
              const label = index === 0 ? text.today : index === 1 ? text.tomorrow : parts.weekday;
              return (
                <li key={day.date} style={{ "--i": Math.min(index, 10) } as CSSProperties}>
                  <button
                    type="button"
                    className="reservation-date"
                    aria-pressed={day.date === data.date}
                    disabled={!day.open || pending}
                    onClick={() => show({ date: day.date })}
                  >
                    <span>{label}</span>
                    <strong>{parts.dayMonth}</strong>
                    {day.open ? null : <small>{text.closed}</small>}
                  </button>
                </li>
              );
            })}
          </ul>
          {data.refused === "date" ? (
            <p className="checkout-alert checkout-alert--notice" role="status">
              <AlertCircle size={17} aria-hidden="true" />
              {text.refusedDate}
            </p>
          ) : null}
        </section>

        <section className="checkout-section" aria-labelledby="reservation-time-heading" aria-busy={pending}>
          <h2 id="reservation-time-heading" className="reservation-heading">
            {text.timeHeading}
          </h2>
          {pending ? (
            <p className="reservation-hint" role="status">
              <ServingSpinner /> {text.loadingTimes}
            </p>
          ) : !data.dates.some((d) => d.open) ? (
            <p className="checkout-caption">{text.noDates}</p>
          ) : data.times.length === 0 ? (
            data.refused ? null : <p className="checkout-caption">{text.noTimes}</p>
          ) : (
            <div className="reservation-times" role="radiogroup" aria-label={text.timesLabel}>
              {data.times.map((slot, index) => (
                <label key={slot.time} className="reservation-time" style={{ "--i": Math.min(index, 12) } as CSSProperties}>
                  <input
                    type="radio"
                    name="reservation-time"
                    value={slot.time}
                    checked={time === slot.time}
                    disabled={!slot.available}
                    onChange={() => setPicked({ key: viewKey, time: slot.time })}
                  />
                  <span>
                    {slot.time}
                    {slot.available ? null : <small>{text.full}</small>}
                  </span>
                </label>
              ))}
            </div>
          )}
        </section>

        <section className="checkout-section" aria-labelledby="reservation-details-heading">
          <h2 id="reservation-details-heading" className="reservation-heading">
            {text.detailsHeading}
          </h2>
          <label className="text-field">
            <span>{text.nameLabel}</span>
            <input
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (fieldError === "name") setFieldError(null);
              }}
              maxLength={80}
              autoComplete="name"
              placeholder={text.namePlaceholder}
              required
              aria-invalid={fieldError === "name" || undefined}
              aria-describedby={fieldError === "name" ? "reservation-name-error" : undefined}
            />
            {fieldError === "name" ? (
              <small id="reservation-name-error" className="text-field__hint text-field__hint--error">
                {text.nameMissing}
              </small>
            ) : null}
          </label>
          <label className="text-field">
            <span>{text.phoneLabel}</span>
            <input
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(event) => {
                setPhone(event.target.value);
                if (fieldError === "phone") setFieldError(null);
              }}
              maxLength={20}
              autoComplete="tel"
              placeholder={text.phonePlaceholder}
              required
              aria-invalid={fieldError === "phone" || undefined}
              aria-describedby="reservation-phone-hint"
            />
            <small id="reservation-phone-hint" className={fieldError === "phone" ? "text-field__hint text-field__hint--error" : "text-field__hint"} aria-live="polite">
              {fieldError === "phone" ? text.phoneInvalid : text.phoneHint}
            </small>
          </label>
          <p className="checkout-caption">{terms}</p>
        </section>

        <div className="payment-dock checkout-dock">
          {error ? (
            <p className="checkout-alert" role="alert">
              <AlertCircle size={17} aria-hidden="true" />
              {error}
            </p>
          ) : null}
          <button className="primary-button" type="submit" disabled={!time || sending || pending} aria-busy={sending}>
            {sending ? text.sending : time ? text.submit(time) : text.pickTime}
          </button>
        </div>
      </form>
    </div>
  );
}
