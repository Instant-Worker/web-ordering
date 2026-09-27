"use client";

import { useRef, useState, type FormEvent } from "react";
import { Mail, MessageCircle } from "lucide-react";
import { siteCopy } from "@/lib/marketing/content";
import {
  cleanDemoRequest,
  demoRequestText,
  isDemoRequestComplete,
  mailtoLink,
  whatsappLink,
  type SalesContact,
} from "@/lib/marketing/demo-request";
import type { SiteLocale } from "@/lib/marketing/routes";

/**
 * The demo request form. Sending opens WhatsApp or the visitor's mail app with the request written
 * out; nothing is stored on Servana's side. The buttons only appear for the channels that have a
 * sales contact configured.
 */
export function DemoForm({ locale, productNames, contact }: { locale: SiteLocale; productNames: string[]; contact: SalesContact }) {
  const copy = siteCopy[locale].demo.form;
  const [error, setError] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const hasContact = Boolean(contact.whatsapp || contact.email);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const channel = submitter?.value === "email" ? "email" : "whatsapp";
    const text = (key: string) => String(form.get(key) ?? "");
    const request = cleanDemoRequest({
      name: text("name"),
      restaurant: text("restaurant"),
      city: text("city"),
      outlets: text("outlets"),
      interests: form.getAll("interest").map(String),
      pos: text("pos"),
      message: text("message"),
    });
    if (!isDemoRequestComplete(request)) {
      setError(true);
      requestAnimationFrame(() => errorRef.current?.focus());
      return;
    }
    setError(false);
    const body = demoRequestText(request, {
      intro: copy.intro,
      name: copy.name,
      restaurant: copy.restaurant,
      city: copy.city,
      outlets: copy.outlets,
      interest: copy.interest,
      pos: copy.pos,
      message: copy.message,
    });
    const href =
      channel === "email" && contact.email
        ? mailtoLink(contact.email, copy.subject(request.restaurant), body)
        : contact.whatsapp
          ? whatsappLink(contact.whatsapp, body)
          : null;
    if (!href) return;
    if (href.startsWith("mailto:")) window.location.href = href;
    else window.open(href, "_blank", "noopener");
  };

  return (
    <form className="demo-form" onSubmit={onSubmit} noValidate>
      <div className="demo-form__row">
        <label className="demo-field">
          <span>{copy.name}</span>
          <input name="name" autoComplete="name" required maxLength={80} />
        </label>
        <label className="demo-field">
          <span>{copy.restaurant}</span>
          <input name="restaurant" autoComplete="organization" required maxLength={120} />
        </label>
      </div>
      <div className="demo-form__row">
        <label className="demo-field">
          <span>{copy.city}</span>
          <input name="city" autoComplete="address-level2" required maxLength={80} />
        </label>
        <label className="demo-field">
          <span>{copy.outlets}</span>
          <select name="outlets" defaultValue={copy.outletOptions[0]}>
            {copy.outletOptions.map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className="demo-field demo-field--choices">
        <legend>{copy.interest}</legend>
        <div className="demo-choices">
          {productNames.map((name) => (
            <label key={name} className="demo-choice">
              <input type="checkbox" name="interest" value={name} />
              <span>{name}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="demo-field">
        <span>
          {copy.pos} <small>({copy.optional})</small>
        </span>
        <input name="pos" placeholder={copy.posPlaceholder} maxLength={80} />
      </label>
      <label className="demo-field">
        <span>
          {copy.message} <small>({copy.optional})</small>
        </span>
        <textarea name="message" rows={4} placeholder={copy.messagePlaceholder} maxLength={1000} />
      </label>

      <p className="demo-form__error" role="alert" tabIndex={-1} ref={errorRef} hidden={!error}>
        {copy.required}
      </p>

      {hasContact ? (
        <div className="demo-form__actions">
          {contact.whatsapp ? (
            <button type="submit" value="whatsapp" className="site-button site-button--primary">
              <MessageCircle aria-hidden="true" />
              {copy.sendWhatsApp}
            </button>
          ) : null}
          {contact.email ? (
            <button type="submit" value="email" className={`site-button ${contact.whatsapp ? "site-button--ghost" : "site-button--primary"}`}>
              <Mail aria-hidden="true" />
              {copy.sendEmail}
            </button>
          ) : null}
        </div>
      ) : (
        <p className="site-note">{copy.notConfigured}</p>
      )}
    </form>
  );
}
