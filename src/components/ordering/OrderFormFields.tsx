"use client";

import { FORM_LIMITS, answerProblem, type FormField } from "@/lib/ordering/forms";
import { useOrder } from "./OrderProvider";

export type FormErrors = Record<string, string>;

/** The guest's answers checked with the server's own rule, so a gap is shown before anything is sent. */
export function formErrors(fields: readonly FormField[], answers: Readonly<Record<string, string>>, problemText: Record<string, string>): FormErrors {
  const errors: FormErrors = {};
  for (const field of fields) {
    const problem = answerProblem(field, answers[field.id]);
    if (problem) errors[field.id] = problemText[problem];
  }
  return errors;
}

/**
 * The merchant's questions at checkout (ADR-038), such as the room and bed for room service. Labels are
 * the merchant's words, in English when the merchant gave them and the guest reads English.
 */
export function OrderFormFields({
  fields,
  answers,
  errors,
  onChange,
}: {
  fields: readonly FormField[];
  answers: Readonly<Record<string, string>>;
  errors: FormErrors;
  onChange: (fieldId: string, value: string) => void;
}) {
  const { copy, locale, entry } = useOrder();
  const say = (text: string, english: string | null) => (locale === "en" && english ? english : text);

  return (
    <section className="checkout-section order-form" aria-labelledby="order-form-heading">
      <div className="checkout-section__heading">
        <p className="eyebrow">{copy.formEyebrow}</p>
        <h2 id="order-form-heading">{entry.modeName ?? copy.formTitle}</h2>
      </div>
      {fields.map((field) => {
        const label = say(field.label, field.labelEn);
        const error = errors[field.id];
        const hintId = `order-form-${field.id}-hint`;
        const describedBy = error || field.help ? hintId : undefined;
        const hint = error || field.help ? (
          <small id={hintId} className={error ? "text-field__hint text-field__hint--error" : "text-field__hint"} aria-live="polite">
            {error ?? field.help}
          </small>
        ) : null;
        const heading = (
          <span className="order-form__label">
            {label}
            {field.required ? null : <span className="status-chip status-chip--optional">{copy.optional}</span>}
          </span>
        );

        if (field.type === "choice") {
          return (
            <fieldset key={field.id} className="order-form__choices" id={`order-form-${field.id}`} tabIndex={-1} aria-describedby={describedBy} aria-invalid={error ? true : undefined}>
              <legend>{heading}</legend>
              <div className="order-form__options">
                {field.options.map((option) => (
                  <label key={option.id} className="order-form__option">
                    <input
                      type="radio"
                      name={`order-form-${field.id}`}
                      value={option.id}
                      checked={answers[field.id] === option.id}
                      onChange={() => onChange(field.id, option.id)}
                      required={field.required}
                    />
                    <span>{say(option.label, option.labelEn)}</span>
                  </label>
                ))}
              </div>
              {hint}
            </fieldset>
          );
        }
        const isNumber = field.type === "number";
        return (
          <label key={field.id} className="text-field">
            {heading}
            <input
              id={`order-form-${field.id}`}
              value={answers[field.id] ?? ""}
              onChange={(event) => onChange(field.id, isNumber ? event.target.value.replace(/\D/g, "") : event.target.value)}
              inputMode={isNumber ? "numeric" : undefined}
              pattern={isNumber ? "[0-9]*" : undefined}
              maxLength={isNumber ? FORM_LIMITS.digits : FORM_LIMITS.text}
              placeholder={field.placeholder ?? undefined}
              required={field.required}
              autoComplete="off"
              aria-invalid={error ? true : undefined}
              aria-describedby={describedBy}
            />
            {hint}
          </label>
        );
      })}
    </section>
  );
}
