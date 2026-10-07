"use client";

import { ExternalLink, Star } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { fetchFeedback, sendFeedback, type FeedbackContact, type GuestFeedback } from "@/lib/ordering/guest-order";
import { useOrder } from "./OrderProvider";

const COMMENT_MAX = 500;
/** From this rating up the guest is offered the public review link; below it, asked what went wrong (ADR-041). */
const HIGH_RATING = 4;
type ContactChoice = "none" | FeedbackContact["channel"];
/** Refusals no retry can fix: the form gives way to the server's state and says why. */
const SETTLED = new Set(["already_submitted", "not_completed", "disabled", "not_found"]);
const CLOSED: GuestFeedback = { canSubmit: false, submitted: false, rating: null, reviewUrl: null };

/**
 * A completed order's rating, on its status page. The server decides whether the form shows (feedback
 * on, order completed, not rated yet) and checks every value again; this only collects them.
 */
export function OrderFeedback({ orderId }: { orderId: string }) {
  const { tenant, copy } = useOrder();
  const text = copy.feedback;
  const [state, setState] = useState<GuestFeedback | null>(null);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [contactChoice, setContactChoice] = useState<ContactChoice>("none");
  const [contactValue, setContactValue] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closedReason, setClosedReason] = useState<string | null>(null);
  const thanksRef = useRef<HTMLHeadingElement>(null);
  const sentHere = useRef(false);
  const id = useId();

  useEffect(() => {
    let live = true;
    void fetchFeedback(tenant.slug, orderId).then((next) => {
      if (live) setState(next);
    });
    return () => {
      live = false;
    };
  }, [tenant.slug, orderId]);

  // After sending, keyboard and screen reader users land on the thank-you.
  useEffect(() => {
    if (state?.submitted && sentHere.current) thanksRef.current?.focus();
  }, [state?.submitted]);

  if (!state) return null;
  if (!state.canSubmit && !state.submitted) {
    // Said only when this page's own send was refused; otherwise there is simply nothing to rate.
    return closedReason ? (
      <p className="feedback-card feedback-card__closed" role="status">
        {closedReason}
      </p>
    ) : null;
  }

  if (state.submitted) {
    const high = (state.rating ?? 0) >= HIGH_RATING;
    return (
      <section className="feedback-card feedback-card--thanks" aria-labelledby={`${id}-thanks`}>
        <h2 id={`${id}-thanks`} ref={thanksRef} tabIndex={-1}>{text.thanksTitle}</h2>
        {high && state.reviewUrl ? <p>{text.thanksHigh}</p> : !high ? <p>{text.thanksLow}</p> : null}
        {state.reviewUrl ? (
          <a className="secondary-button feedback-card__review" href={state.reviewUrl} target="_blank" rel="noopener noreferrer">
            {text.writeReview} <ExternalLink size={17} aria-hidden="true" /><span className="sr-only"> {text.opensNewTab}</span>
          </a>
        ) : null}
      </section>
    );
  }

  const low = rating > 0 && rating < HIGH_RATING;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sending) return;
    if (!rating) {
      setError(text.error.rating);
      return;
    }
    setSending(true);
    setError(null);
    const contact = low && contactChoice !== "none" && contactValue.trim() ? { channel: contactChoice, value: contactValue } : null;
    const result = await sendFeedback(tenant.slug, orderId, { rating, comment, contact });
    setSending(false);
    if (result.ok) {
      sentHere.current = true;
      setState(result.value);
      return;
    }
    const failure = result.error as { code: string; field?: string };
    if (SETTLED.has(failure.code)) {
      const fresh = await fetchFeedback(tenant.slug, orderId);
      if (fresh?.canSubmit) {
        // The state changed back in between (switched on again): keep the form and let the guest resend.
        setError(text.error.other);
        return;
      }
      setClosedReason(text.error[failure.code] ?? text.error.other);
      setState(fresh ?? CLOSED);
      return;
    }
    setError((failure.code === "invalid" && failure.field ? text.error[failure.field] : text.error[failure.code]) ?? text.error.other);
  };

  return (
    <section className="feedback-card" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{text.title}</h2>
      <p className="feedback-card__lead">{text.lead}</p>
      <form onSubmit={(event) => void submit(event)} noValidate>
        <fieldset className="feedback-stars">
          <legend className="sr-only">{text.ratingLegend}</legend>
          {[1, 2, 3, 4, 5].map((value) => (
            <label key={value} className="feedback-star" data-on={value <= rating || undefined}>
              <input
                className="sr-only"
                type="radio"
                name={`${id}-rating`}
                value={value}
                checked={rating === value}
                onChange={() => {
                  setRating(value);
                  setError(null);
                }}
              />
              <Star size={34} aria-hidden="true" />
              <span className="sr-only">{text.starLabel(value, text.ratingNames[value - 1])}</span>
            </label>
          ))}
        </fieldset>
        <p className="feedback-card__name" aria-hidden="true">{rating ? text.ratingNames[rating - 1] : " "}</p>

        {rating ? (
          <div className="feedback-card__more" key={low ? "low" : "high"}>
            <label className="text-field feedback-field">
              {low ? text.commentLow : text.commentHigh}
              <textarea
                value={comment}
                maxLength={COMMENT_MAX}
                rows={3}
                onChange={(event) => {
                  setComment(event.target.value);
                  setError(null);
                }}
                aria-describedby={`${id}-left`}
              />
              <small id={`${id}-left`}>{text.charsLeft(COMMENT_MAX - comment.length)}</small>
            </label>

            {low ? (
              <fieldset className="feedback-contact">
                <legend>{text.contactLegend}</legend>
                <div className="feedback-contact__choices">
                  {(["none", "whatsapp", "email"] as const).map((choice) => (
                    <label key={choice} data-on={contactChoice === choice || undefined}>
                      <input
                        className="sr-only"
                        type="radio"
                        name={`${id}-contact`}
                        value={choice}
                        checked={contactChoice === choice}
                        onChange={() => {
                          setContactChoice(choice);
                          setContactValue("");
                        }}
                      />
                      {choice === "none" ? text.contactNone : choice === "whatsapp" ? text.contactWhatsapp : text.contactEmail}
                    </label>
                  ))}
                </div>
                {contactChoice !== "none" ? (
                  <label className="text-field feedback-field">
                    {contactChoice === "whatsapp" ? text.contactWhatsappLabel : text.contactEmailLabel}
                    <input
                      type={contactChoice === "whatsapp" ? "tel" : "email"}
                      inputMode={contactChoice === "whatsapp" ? "tel" : "email"}
                      autoComplete={contactChoice === "whatsapp" ? "tel" : "email"}
                      maxLength={contactChoice === "whatsapp" ? 20 : 254}
                      value={contactValue}
                      onChange={(event) => {
                        setContactValue(event.target.value);
                        setError(null);
                      }}
                      aria-describedby={`${id}-contact-hint`}
                    />
                    <small id={`${id}-contact-hint`}>{text.contactHint}</small>
                  </label>
                ) : null}
              </fieldset>
            ) : null}
          </div>
        ) : null}

        {error ? <p className="checkout-alert" role="alert">{error}</p> : null}
        <button className="primary-button feedback-card__submit" type="submit" disabled={sending} aria-busy={sending}>
          {sending ? text.sending : text.submit}
        </button>
      </form>
    </section>
  );
}
