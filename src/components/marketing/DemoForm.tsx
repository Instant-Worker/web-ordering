"use client";

import { useRef, useState, type FormEvent } from "react";
import { Mail } from "lucide-react";
import { siteCopy } from "@/lib/marketing/content";
import { cleanDemoRequest, demoRequestText, isDemoRequestComplete, mailtoLink, whatsappLink } from "@/lib/marketing/demo-request";
import type { SiteLocale } from "@/lib/marketing/routes";
import { track } from "@/lib/telemetry/browser";
import { useSalesContact, WhatsAppGlyph } from "./SiteContact";

/**
 * The demo request form. Sending opens WhatsApp (or the visitor's mail app) with the request written
 * out; nothing is stored on Servana's side. Only the name and restaurant are required, because every
 * extra field costs replies (docs/research/LANDING_PAGE_CONVERSION.md). The `short` form on the home
 * page asks for those two and the number of stores; the rest comes up in the chat.
 */
export function DemoForm({ locale, productNames, variant = "full" }: { locale: SiteLocale; productNames: string[]; variant?: "full" | "short" }) {
  const copy = siteCopy[locale].demo.form;
  const contact = useSalesContact();
  const [error, setError] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const hasContact = Boolean(contact.whatsapp || contact.email);
  const full = variant === "full";

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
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
      track("site.demo_form_blocked", { locale, form: variant });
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
    const channel = submitter?.value === "email" && contact.email ? "email" : "whatsapp";
    track("site.demo_form_sent", { channel, locale, form: variant, outlets: request.outlets, interest_count: request.interests.length });
    if (channel === "email" && contact.email) {
      window.location.href = mailtoLink(contact.email, copy.subject(request.restaurant), body);
    } else if (contact.whatsapp) {
      window.open(whatsappLink(contact.whatsapp, body), "_blank", "noopener");
    }
  };

  const optional = <small>({copy.optional})</small>;

  return (
    <form className="demo-form" onSubmit={onSubmit} noValidate>
      <div className="demo-form__row">
        <label className="demo-field">
          <span>{copy.name}</span>
          <input name="name" autoComplete="name" required aria-required="true" maxLength={80} />
        </label>
        <label className="demo-field">
          <span>{copy.restaurant}</span>
          <input name="restaurant" autoComplete="organization" required aria-required="true" maxLength={120} />
        </label>
      </div>
      <div className="demo-form__row">
        {full ? (
          <label className="demo-field">
            <span>
              {copy.city} {optional}
            </span>
            <input name="city" autoComplete="address-level2" maxLength={80} />
          </label>
        ) : null}
        <label className="demo-field">
          <span>{copy.outlets}</span>
          <select name="outlets" defaultValue={copy.outletOptions[0]}>
            {copy.outletOptions.map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </label>
      </div>
      {full ? (
        <>
          <fieldset className="demo-field demo-field--choices">
            <legend>
              {copy.interest} {optional}
            </legend>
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
              {copy.pos} {optional}
            </span>
            <input name="pos" placeholder={copy.posPlaceholder} maxLength={80} />
          </label>
          <label className="demo-field">
            <span>
              {copy.message} {optional}
            </span>
            <textarea name="message" rows={4} placeholder={copy.messagePlaceholder} maxLength={1000} />
          </label>
        </>
      ) : null}

      <p className="demo-form__error" role="alert" tabIndex={-1} ref={errorRef} hidden={!error}>
        {copy.required}
      </p>

      {hasContact ? (
        <div className="demo-form__actions">
          {contact.whatsapp ? (
            <button type="submit" value="whatsapp" className="site-button site-button--whatsapp">
              <WhatsAppGlyph />
              {copy.sendWhatsApp}
            </button>
          ) : null}
          {contact.email && full ? (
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
