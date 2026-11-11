"use client";

import { Check, Gift, LogOut, Mail, QrCode, Sparkles, Ticket, X } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ServingLoader, ServingSpinner } from "@/components/motion/ServingLoader";
import { isEmailAddress, normalizePhone } from "@/lib/contact";
import { EMAIL_CONFIRM_HOURS } from "@/lib/crm/email-optin-text";
import { formatIdr } from "@/lib/ordering/cart";
import type { OrderingCopy } from "@/lib/ordering/copy";
import {
  fetchLoyalty,
  fetchMemberQr,
  identifyMember,
  loyaltyText,
  memberReady,
  redeemMemberReward,
  requestMemberEmail,
  signOutMember,
  stopMemberEmailPromo,
  verifyMember,
  type LoyaltyEmail,
  type LoyaltyMember,
  type LoyaltyView,
} from "@/lib/ordering/loyalty";
import { motionDuration } from "@/lib/motion";
import { track } from "@/lib/telemetry/browser";
import { useExit } from "./motion";
import { currentFocus, restoreFocus, trapTab } from "./focus-trap";
import { useOrder } from "./OrderProvider";

/*
 * The guest's points in Servana Order (ADR-035): sign in with a phone number (and a WhatsApp code when
 * the programme asks for one). A number without a code only collects points; a number verified by code
 * sees points, tier, vouchers and rewards for this store (#365). Vouchers are picked here and priced by
 * the server at checkout.
 */


/** The points button in the menu header and at checkout; hidden where the store has no points programme. */
export function LoyaltyButton({ className = "loyalty-chip" }: { className?: string }) {
  const { loyalty, copy, setLoyaltyOpen } = useOrder();
  const text = loyaltyText(copy, loyalty?.mode);
  if (!loyalty?.available) return null;
  const points = loyalty.member && memberReady(loyalty) ? loyalty.member.points : null;
  return (
    <button
      className={className}
      type="button"
      aria-haspopup="dialog"
      onClick={() => {
        track("order.loyalty_opened", { signed_in: Boolean(loyalty.session) });
        setLoyaltyOpen(true);
      }}
    >
      <Sparkles size={15} aria-hidden="true" />
      <span>
        {points === null
          ? text.open
          : loyalty.mode === "stamps"
            ? copy.loyalty.stamps.open(points.toLocaleString("id-ID"))
            : copy.loyalty.openWithPoints(points.toLocaleString("id-ID"))}
      </span>
    </button>
  );
}

/** Rendered once per page by the provider's state; opens over whatever the guest is looking at. */
export function LoyaltySheet() {
  const { loyaltyOpen, setLoyaltyOpen } = useOrder();
  if (!loyaltyOpen) return null;
  return <LoyaltyDialog onClose={() => setLoyaltyOpen(false)} />;
}

/** `phone` null: the code went to the signed-in number, to spend points (ADR-064). */
type Step = { kind: "loading" } | { kind: "failed" } | { kind: "phone" } | { kind: "code"; phone: string | null; masked: string; email?: string; rejoin?: boolean } | { kind: "summary" } | { kind: "rejoined" };

function initialStep(view: LoyaltyView | null): Step {
  if (!view) return { kind: "loading" };
  return memberReady(view) ? { kind: "summary" } : { kind: "phone" };
}

function LoyaltyDialog({ onClose }: { onClose: () => void }) {
  const { tenant, copy, locale, loyalty, setLoyalty, voucherCode, setVoucherCode, showToast } = useOrder();
  const text = loyaltyText(copy, loyalty?.mode);
  const [step, setStep] = useState<Step>(() => initialStep(loyalty));
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [rejoinPromo, setRejoinPromo] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  // One key per reward until it goes through, so a second tap after a lost answer returns the same voucher.
  const rewardKeys = useRef(new Map<string, string>());

  const { closing, close } = useExit(onClose, motionDuration.base);
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });

  useEffect(() => {
    const opener = currentFocus();
    closeButtonRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current();
      trapTab(event, dialogRef.current);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
      restoreFocus(opener);
    };
  }, []);

  // Always read fresh when opened: points change after every order.
  useEffect(() => {
    let live = true;
    void fetchLoyalty(tenant.slug).then((result) => {
      if (!live) return;
      if (!result.ok) {
        setStep((current) => (current.kind === "loading" ? { kind: "failed" } : current));
        return;
      }
      setLoyalty(result.value);
      setStep((current) => (current.kind === "loading" || current.kind === "summary" || current.kind === "failed" ? initialStep(result.value) : current));
    });
    return () => {
      live = false;
    };
  }, [tenant.slug, setLoyalty]);

  // Server messages are in Indonesian; in English the sheet says it in general terms.
  const say = (message: string | undefined, fallback: string) => (locale === "id" && message ? message : fallback);

  async function submitPhone(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const normalized = normalizePhone(phone);
    if (!normalized) {
      setError(copy.phoneInvalid);
      return;
    }
    setBusy("phone");
    setError(null);
    const result = await identifyMember(tenant.slug, phone);
    setBusy(null);
    if (!result.ok) {
      setError(result.error.code === "verification_unavailable" ? text.noVerification : say(result.error.message, copy.loyalty.failed));
      return;
    }
    if (result.value.state === "code_sent") {
      setCode("");
      setStep({ kind: "code", phone, masked: result.value.phone, email: result.value.email });
      return;
    }
    track("order.loyalty_signed_in", { verified: false });
    setLoyalty(result.value.loyalty);
    setStep({ kind: "summary" });
  }

  /** A guest signed in without a code asks for one to the same number, to spend points. */
  async function requestSpendCode(rejoin = false) {
    if (busy) return;
    setBusy("verify");
    setError(null);
    const result = await identifyMember(tenant.slug, null);
    setBusy(null);
    if (!result.ok) {
      setError(result.error.code === "verification_unavailable" ? text.spendUnavailable : say(result.error.message, copy.loyalty.failed));
      return;
    }
    if (result.value.state === "code_sent") {
      setCode("");
      setStep({ kind: "code", phone: null, masked: result.value.phone, email: result.value.email, ...(rejoin ? { rejoin: true } : {}) });
    }
  }

  async function submitCode(event: FormEvent) {
    event.preventDefault();
    if (busy || step.kind !== "code") return;
    setBusy("code");
    setError(null);
    const result = await verifyMember(tenant.slug, step.phone, code.trim(), step.rejoin ? { promo: rejoinPromo } : undefined);
    setBusy(null);
    if (!result.ok) {
      const left = result.error.details?.attemptsLeft;
      setError(result.error.code === "code_wrong" && typeof left === "number" ? copy.loyalty.attemptsLeft(left) : say(result.error.message, copy.loyalty.failed));
      return;
    }
    track("order.loyalty_signed_in", { verified: true });
    setLoyalty(result.value);
    setStep(step.rejoin ? { kind: "rejoined" } : { kind: "summary" });
  }

  async function signOut() {
    setBusy("sign_out");
    await signOutMember(tenant.slug);
    setBusy(null);
    setVoucherCode(null);
    setLoyalty(loyalty ? { ...loyalty, session: null, member: null } : null);
    setPhone("");
    setError(null);
    setStep({ kind: "phone" });
  }

  function chooseVoucher(voucher: string) {
    setVoucherCode(voucher);
    track("order.voucher_chosen", { source: "wallet" });
    showToast(copy.loyalty.voucherApplied(voucher));
    close();
  }

  async function redeem(programId: string) {
    if (busy) return;
    const key = rewardKeys.current.get(programId) ?? crypto.randomUUID();
    rewardKeys.current.set(programId, key);
    setBusy(`reward:${programId}`);
    setError(null);
    const result = await redeemMemberReward(tenant.slug, programId, key);
    setBusy(null);
    if (!result.ok) {
      // A refused reward will not change on a retry with the same key; a lost answer might.
      if (result.error.code !== "network") rewardKeys.current.delete(programId);
      setError(say(result.error.message, copy.loyalty.failed));
      return;
    }
    rewardKeys.current.delete(programId);
    track("order.reward_redeemed", { points_spent: result.value.voucher.pointsSpent });
    setLoyalty(result.value.loyalty);
    showToast(copy.loyalty.redeemed(result.value.voucher.code));
  }

  const date = (iso: string) => new Date(iso).toLocaleDateString(locale === "id" ? "id-ID" : "en-GB", { day: "numeric", month: "short", year: "numeric" });

  return (
    <div className={closing ? "sheet-backdrop sheet-backdrop--closing" : "sheet-backdrop"} onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <section
        ref={dialogRef}
        className={closing ? "loyalty-sheet item-sheet--closing" : "loyalty-sheet"}
        role="dialog"
        aria-modal="true"
        aria-labelledby="loyalty-sheet-title"
      >
        <header className="loyalty-sheet__header">
          <h2 id="loyalty-sheet-title">{step.kind === "code" && step.rejoin ? copy.loyalty.rejoin : text.title}</h2>
          <button ref={closeButtonRef} className="icon-button" type="button" onClick={close} aria-label={text.close}>
            <X size={21} aria-hidden="true" />
          </button>
        </header>
        <div className="loyalty-sheet__body" aria-live="polite" aria-busy={step.kind === "loading"}>
          {step.kind === "loading" ? <ServingLoader scene="bowl" size="sm" label={copy.loyalty.loading} /> : null}
          {step.kind === "failed" ? <p className="checkout-alert" role="alert">{copy.loyalty.failed}</p> : null}

          {step.kind === "phone" ? (
            loyalty?.requiresVerification && !loyalty.verificationAvailable ? (
              <p className="loyalty-sheet__note">{text.noVerification}</p>
            ) : (
              <form className="loyalty-form" onSubmit={(event) => void submitPhone(event)} noValidate>
                <p className="loyalty-sheet__note">{copy.loyalty.intro}</p>
                <label className="text-field">
                  <span>{copy.loyalty.phoneLabel}</span>
                  <input
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    maxLength={20}
                    value={phone}
                    placeholder={copy.loyalty.phonePlaceholder}
                    onChange={(event) => {
                      setPhone(event.target.value);
                      setError(null);
                    }}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? "loyalty-error" : undefined}
                  />
                </label>
                <button className="primary-button" type="submit" disabled={Boolean(busy) || !phone.trim()} aria-busy={busy === "phone"}>
                  {busy === "phone" ? <ServingSpinner /> : null}
                  {loyalty?.requiresVerification ? copy.loyalty.sendCode : text.signIn}
                </button>
              </form>
            )
          ) : null}

          {step.kind === "code" ? (
            <form className="loyalty-form" onSubmit={(event) => void submitCode(event)} noValidate>
              {step.email ? (
                <p id="loyalty-code-note" className="loyalty-sheet__fallback" role="status">
                  <strong>{copy.loyalty.codeFallbackLead}</strong>
                  <br />
                  {copy.loyalty.codeSentEmail(step.email)}
                </p>
              ) : (
                <p className="loyalty-sheet__note">{step.rejoin ? copy.loyalty.rejoinCodeSent(step.masked) : copy.loyalty.codeSent(step.masked)}</p>
              )}
              <label className="text-field">
                <span>{copy.loyalty.codeLabel}</span>
                <input
                  className="loyalty-form__code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]*"
                  maxLength={6}
                  value={code}
                  onChange={(event) => {
                    setCode(event.target.value.replace(/\D/g, ""));
                    setError(null);
                  }}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={[error ? "loyalty-error" : null, step.email ? "loyalty-code-note" : null].filter(Boolean).join(" ") || undefined}
                />
              </label>
              {step.rejoin ? (
                <label className="loyalty-email__consent">
                  <input type="checkbox" checked={rejoinPromo} onChange={(event) => setRejoinPromo(event.target.checked)} />
                  <span>
                    {copy.loyalty.rejoinPromo}
                    <small className="loyalty-email__consent-note">{copy.loyalty.rejoinPromoNote}</small>
                  </span>
                </label>
              ) : null}
              <button className="primary-button" type="submit" disabled={Boolean(busy) || code.length !== 6} aria-busy={busy === "code"}>
                {busy === "code" ? <ServingSpinner /> : null}
                {step.rejoin ? copy.loyalty.rejoin : copy.loyalty.verify}
              </button>
              <div className="loyalty-form__links">
                {step.phone === null ? (
                  <button className="text-button" type="button" onClick={() => setStep({ kind: "summary" })}>{copy.back}</button>
                ) : (
                  <button className="text-button" type="button" onClick={() => setStep({ kind: "phone" })}>{copy.loyalty.changeNumber}</button>
                )}
                <button
                  className="text-button"
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={(event) => void (step.phone === null ? requestSpendCode(step.rejoin) : submitPhone(event))}
                >
                  {copy.loyalty.resend}
                </button>
              </div>
            </form>
          ) : null}

          {step.kind === "rejoined" ? (
            <div className="loyalty-rejoin-done">
              <span className="loyalty-rejoin-done__mark" aria-hidden="true">
                <Check size={26} />
              </span>
              <h3>{copy.loyalty.rejoinDoneTitle}</h3>
              <p>{copy.loyalty.rejoinDoneNote}</p>
              <button className="primary-button" type="button" onClick={close}>
                {copy.loyalty.rejoinDone}
              </button>
            </div>
          ) : null}

          {step.kind === "summary" && loyalty ? (
            <LoyaltySummary
              copy={copy}
              view={loyalty}
              member={loyalty.member}
              voucherCode={voucherCode}
              busy={busy}
              date={date}
              onUse={chooseVoucher}
              onRedeem={(id) => void redeem(id)}
              onVerify={() => void requestSpendCode()}
              onRejoin={() => void requestSpendCode(true)}
              onSignOut={() => void signOut()}
              memberQr={() => fetchMemberQr(tenant.slug)}
            />
          ) : null}
          {/* The optional email (#630): a verified member only, and only where a confirmation email can go. */}
          {step.kind === "summary" && loyalty?.canSpend && loyalty.member && loyalty.email ? <MemberEmail email={loyalty.email} /> : null}

          {error ? <p id="loyalty-error" className="checkout-alert" role="alert">{error}</p> : null}
        </div>
      </section>
    </div>
  );
}

/** The signed-in sheet. Takes `copy` as a prop, not from useOrder, so a test can render each state (review of #331). */
export function LoyaltySummary({
  copy,
  view,
  member,
  voucherCode,
  busy,
  date,
  onUse,
  onRedeem,
  onVerify,
  onRejoin,
  onSignOut,
  memberQr,
}: {
  copy: OrderingCopy;
  view: LoyaltyView;
  member: LoyaltyMember | null;
  voucherCode: string | null;
  busy: string | null;
  date: (iso: string) => string;
  onUse: (code: string) => void;
  onRedeem: (programId: string) => void;
  onVerify: () => void;
  /** "Daftar lagi" for a number whose data was erased (#748). */
  onRejoin: () => void;
  onSignOut: () => void;
  /** A new one-time member QR for the cashier (#403); absent where the page cannot ask for one. */
  memberQr?: () => Promise<MemberQrResult>;
}) {
  // Spending needs a number verified by code, whatever the store's sign-in setting (ADR-064).
  const canSpend = view.canSpend;
  // A number without a code only collects points (#365). The server sends no account for it; the sheet
  // draws none either, so an answer from an older server shows nothing of someone else's account.
  const unverifiedSession = Boolean(view.session && !view.session.verified);
  // Stamp mode (#405): a card of circles instead of the points card, and no "Tukar poin".
  const stamps = view.mode === "stamps";
  const text = loyaltyText(copy, view.mode);
  const n = (value: number) => value.toLocaleString("id-ID");
  return (
    <div className="loyalty-summary">
      <div className="loyalty-summary__who">
        <span>{member?.firstName && !unverifiedSession ? copy.loyalty.greeting(member.firstName) : view.session ? copy.loyalty.signedInAs(view.session.phone) : null}</span>
        <button className="text-button" type="button" onClick={onSignOut} disabled={busy === "sign_out"}>
          <LogOut size={15} aria-hidden="true" />
          {copy.loyalty.signOut}
        </button>
      </div>
      {unverifiedSession ? (
        // The same view for a member and a stranger. The code goes to the session's own number, so the
        // guest does not have to sign out first (#324 review).
        <div className="loyalty-sheet__verify">
          <p className="loyalty-sheet__note">{text.earnOnly}</p>
          {view.verificationAvailable ? (
            <>
              <p className="loyalty-sheet__note">{text.verifyToView}</p>
              <button className="primary-button" type="button" onClick={onVerify} disabled={Boolean(busy)} aria-busy={busy === "verify"}>
                {busy === "verify" ? <ServingSpinner /> : null}
                {copy.loyalty.sendCode}
              </button>
            </>
          ) : (
            // No WhatsApp sender at this store: say why the points cannot be seen yet.
            <p className="loyalty-sheet__note">{text.spendUnavailable}</p>
          )}
        </div>
      ) : !member && view.erased ? (
        <div className="loyalty-sheet__verify">
          <div className="loyalty-erased">
            <h3>{copy.loyalty.erasedTitle}</h3>
            <p>{copy.loyalty.erasedNote}</p>
          </div>
          <button className="primary-button" type="button" onClick={onRejoin} disabled={Boolean(busy)} aria-busy={busy === "verify"}>
            {busy === "verify" ? <ServingSpinner /> : null}
            {copy.loyalty.rejoin}
          </button>
        </div>
      ) : !member ? (
        <p className="loyalty-sheet__note">{text.noMember}</p>
      ) : (
        <>
          {stamps && member.stampCard ? <StampCard copy={copy} card={member.stampCard} /> : null}
          {/* No levels in stamp mode (#557 QA S4): a stamp has no multiplier, so there is nothing to climb to. */}
          {stamps ? null : (
            <div className="loyalty-card">
              <div>
                <span className="loyalty-card__label">{copy.loyalty.points}</span>
                <strong className="loyalty-card__points">{n(member.points)}</strong>
                {member.pointsValue > 0 ? <small>{copy.loyalty.pointsWorth(formatIdr(member.pointsValue))}</small> : null}
              </div>
              {member.tier ? (
                <div className="loyalty-card__tier">
                  <span className="loyalty-card__label">{copy.loyalty.tier}</span>
                  <strong>
                    <span className="loyalty-card__dot" style={{ background: member.tier.color }} aria-hidden="true" />
                    {member.tier.name}
                  </strong>
                </div>
              ) : null}
            </div>
          )}
          {/* At the till the cashier scans this to see and use the same points and vouchers (#403). */}
          {canSpend && memberQr ? <MemberQr copy={copy} note={text.memberQrNote} load={memberQr} /> : null}
          {member.nextTier && !stamps ? <p className="loyalty-sheet__note">{copy.loyalty.nextTier(member.nextTier.name, formatIdr(member.nextTier.remainingSpend))}</p> : null}
          {member.nextExpiry ? (
            <p className="loyalty-sheet__note">
              {(stamps ? copy.loyalty.stamps.expiring : copy.loyalty.expiring)(n(member.nextExpiry.points), date(member.nextExpiry.expiresAt))}
            </p>
          ) : null}

          <h3 className="loyalty-summary__heading">{copy.loyalty.vouchers}</h3>
          {member.vouchers.length ? (
            <ul className="loyalty-list">
              {member.vouchers.map((voucher) => {
                const chosen = voucher.code === voucherCode;
                return (
                  <li key={voucher.code} className="loyalty-item">
                    <Ticket size={19} aria-hidden="true" />
                    <div>
                      <strong>{voucher.name}</strong>
                      <small>
                        {voucher.code} · {copy.loyalty.validUntil(date(voucher.expiresAt))}
                        {voucher.minSpend > 0 ? ` · ${copy.loyalty.minSpend(formatIdr(voucher.minSpend))}` : ""}
                      </small>
                    </div>
                    {canSpend && (
                      <button
                        className="secondary-button loyalty-item__action"
                        type="button"
                        disabled={chosen}
                        aria-label={`${chosen ? copy.loyalty.inUse : copy.loyalty.use}: ${voucher.name}`}
                        onClick={() => onUse(voucher.code)}
                      >
                        {chosen ? copy.loyalty.inUse : copy.loyalty.use}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="loyalty-sheet__note">{copy.loyalty.noVouchers}</p>
          )}

          {stamps ? null : (
            <>
              <h3 className="loyalty-summary__heading">{copy.loyalty.rewards}</h3>
              {member.rewards.length ? (
                <ul className="loyalty-list">
                  {member.rewards.map((reward) => {
                    const working = busy === `reward:${reward.programId}`;
                    return (
                      <li key={reward.programId} className="loyalty-item">
                        <Gift size={19} aria-hidden="true" />
                        <div>
                          <strong>{reward.name}</strong>
                          <small>
                            {copy.loyalty.pointsCost(n(reward.pointsCost))}
                            {reward.minSpend > 0 ? ` · ${copy.loyalty.minSpend(formatIdr(reward.minSpend))}` : ""}
                          </small>
                        </div>
                        {canSpend && (
                          <button
                            className="secondary-button loyalty-item__action"
                            type="button"
                            disabled={!reward.affordable || Boolean(busy)}
                            aria-busy={working}
                            aria-label={`${reward.affordable ? copy.loyalty.redeem : copy.loyalty.notEnough}: ${reward.name}`}
                            onClick={() => onRedeem(reward.programId)}
                          >
                            {working ? <><ServingSpinner />{copy.loyalty.redeeming}</> : reward.affordable ? copy.loyalty.redeem : copy.loyalty.notEnough}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="loyalty-sheet__note">{copy.loyalty.noRewards}</p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The optional email in Poin saya (#630, ADR-080). The promo box is separate from WhatsApp and empty by
 * default; nothing is linked until the guest opens the link in the confirmation email. The answer never
 * says whether the address belongs to someone else.
 */
/** The optional email in Poin saya (#630, ADR-080). Exported for its DOM test. */
export function MemberEmail({ email }: { email: LoyaltyEmail }) {
  const { tenant, copy, locale, setLoyalty, showToast } = useOrder();
  const text = copy.loyalty.email;
  // "reactivate": "Aktifkan lagi" after promos stopped; the same form, the box empty again (ADR-080).
  const [editing, setEditing] = useState<false | "edit" | "reactivate">(false);
  const [address, setAddress] = useState("");
  const [promo, setPromo] = useState(false);
  const [busy, setBusy] = useState<"send" | "stop" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const showForm = editing || email.status === "none";
  const say = (message: string | undefined, fallback: string) => (locale === "id" && message ? message : fallback);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const typed = address.trim();
    if (!isEmailAddress(typed)) {
      setError(text.invalid);
      return;
    }
    setBusy("send");
    setError(null);
    const result = await requestMemberEmail(tenant.slug, typed, promo);
    setBusy(null);
    if (!result.ok) {
      setError(result.error.code === "email_unavailable" ? text.unavailable : say(result.error.message, copy.loyalty.failed));
      return;
    }
    track("order.email_optin_requested", { promo });
    setLoyalty(result.value.loyalty);
    setEditing(false);
    setAddress("");
    setPromo(false);
  }

  async function stop() {
    if (busy) return;
    setBusy("stop");
    setError(null);
    const result = await stopMemberEmailPromo(tenant.slug);
    setBusy(null);
    if (!result.ok) {
      setError(say(result.error.message, copy.loyalty.failed));
      return;
    }
    track("order.email_promo_stopped", {});
    setLoyalty(result.value);
    showToast(text.stopped);
  }

  return (
    <section className="loyalty-email" aria-labelledby="loyalty-email-heading">
      <h3 id="loyalty-email-heading" className="loyalty-summary__heading">
        <Mail size={17} aria-hidden="true" />
        {text.heading}
      </h3>
      {email.status === "pending" && email.address ? (
        <>
          <p className="loyalty-sheet__note">{text.pending(email.address, EMAIL_CONFIRM_HOURS)}</p>
          {email.wantsPromo ? <p className="loyalty-sheet__note">{text.pendingPromo}</p> : null}
        </>
      ) : null}
      {email.status === "promo" && email.address ? <p className="loyalty-sheet__note">{text.promoOn(email.address)}</p> : null}
      {email.status === "no_promo" && email.address ? <p className="loyalty-sheet__note">{text.noPromo(email.address)}</p> : null}

      {showForm ? (
        <form className="loyalty-form" onSubmit={(event) => void submit(event)} noValidate>
          <p className="loyalty-sheet__note">{editing === "reactivate" ? text.reactivateIntro : text.intro}</p>
          <label className="text-field">
            <span>{text.label}</span>
            <input
              id="loyalty-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              maxLength={254}
              value={address}
              placeholder={text.placeholder}
              onChange={(event) => {
                setAddress(event.target.value);
                setError(null);
              }}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "loyalty-email-error" : undefined}
            />
          </label>
          <label className="loyalty-email__consent">
            <input id="loyalty-email-promo" type="checkbox" checked={promo} onChange={(event) => setPromo(event.target.checked)} />
            <span>{text.promo}</span>
          </label>
          <button className="primary-button" type="submit" disabled={Boolean(busy) || !address.trim()} aria-busy={busy === "send"}>
            {busy === "send" ? <ServingSpinner /> : null}
            {text.submit}
          </button>
          {editing ? (
            <div className="loyalty-form__links">
              <button
                className="text-button"
                type="button"
                onClick={() => {
                  setEditing(false);
                  setPromo(false);
                  setError(null);
                }}
              >
                {text.cancel}
              </button>
            </div>
          ) : null}
        </form>
      ) : (
        <div className="loyalty-form__links">
          <button className="text-button" type="button" onClick={() => setEditing("edit")} disabled={Boolean(busy)}>
            {email.status === "pending" ? text.change : text.changeEmail}
          </button>
          {email.status === "no_promo" ? (
            <button
              className="text-button"
              type="button"
              onClick={() => {
                setPromo(false);
                setEditing("reactivate");
              }}
              disabled={Boolean(busy)}
            >
              {text.reactivate}
            </button>
          ) : null}
          {email.status === "promo" ? (
            <button className="text-button" type="button" onClick={() => void stop()} disabled={Boolean(busy)} aria-busy={busy === "stop"}>
              {text.stop}
            </button>
          ) : null}
        </div>
      )}
      {error ? (
        <p id="loyalty-email-error" className="checkout-alert" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** "Poin saya" in stamp mode (#405, design crm-c4-poin-saya): one circle per stamp on the card. */
function StampCard({ copy, card }: { copy: OrderingCopy; card: NonNullable<LoyaltyMember["stampCard"]> }) {
  const left = card.perCard - card.filled;
  return (
    <div className="loyalty-stamps">
      <span className="loyalty-card__label">{copy.loyalty.stamps.card}</span>
      <div className="loyalty-stamps__grid" role="img" aria-label={copy.loyalty.stamps.label(card.filled, card.perCard)}>
        {Array.from({ length: card.perCard }, (_, index) => (
          <span key={index} className={index < card.filled ? "loyalty-stamp loyalty-stamp--filled" : "loyalty-stamp"} aria-hidden="true" />
        ))}
      </div>
      {card.waitingVerification ? (
        <p className="loyalty-stamps__full">{copy.loyalty.stamps.fullWaiting}</p>
      ) : card.waitingReward ? (
        // T-31: the reward is Habis or not sold here, so no voucher yet; say so instead of promising one (#573 U-A).
        <p className="loyalty-stamps__full">{copy.loyalty.stamps.waitingReward}</p>
      ) : left > 0 ? (
        <p className="loyalty-stamps__note">{copy.loyalty.stamps.left(left)}</p>
      ) : (
        // Full and the reward is on sale again: the voucher comes with the next order, not "langsung" (#579 item 1).
        <p className="loyalty-stamps__full">{copy.loyalty.stamps.fullNext}</p>
      )}
      {left > 0 && !card.waitingVerification && !card.waitingReward ? <small>{copy.loyalty.stamps.rewardNote}</small> : null}
    </div>
  );
}

type MemberQrResult = { ok: true; value: { token: string; refreshInSeconds: number } } | { ok: false; error: { code: string; message: string } };

/**
 * "QR untuk kasir" (#403): a one-time member token drawn as a QR, redrawn every `refreshInSeconds`
 * (60) while it is open, inside the token's 90 seconds. Only asked for when the guest opens it, so a
 * sheet left open on the table does not keep making tokens unseen.
 */
export function MemberQr({ copy, note = copy.loyalty.memberQrNote, load }: { copy: OrderingCopy; note?: string; load: () => Promise<MemberQrResult> }) {
  const [open, setOpen] = useState(false);
  const [image, setImage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // The latest loader, read when a QR is due: a new function on each render must not ask for a new token.
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  });

  useEffect(() => {
    if (!open) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const draw = async () => {
      const result = await loader.current();
      if (!live) return;
      if (!result.ok) {
        setImage(null);
        setFailed(true);
        return;
      }
      setFailed(false);
      const url = await QRCode.toDataURL(result.value.token, { margin: 1, width: 280, errorCorrectionLevel: "M" }).catch(() => null);
      if (!live) return;
      setImage(url);
      if (!url) setFailed(true);
      timer = setTimeout(() => void draw(), Math.max(10, result.value.refreshInSeconds) * 1000);
    };
    void draw();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      setImage(null);
    };
  }, [open]);

  return (
    <div className="loyalty-qr">
      <button className="secondary-button" type="button" aria-expanded={open} aria-controls="loyalty-qr-panel" onClick={() => setOpen((value) => !value)}>
        <QrCode size={17} aria-hidden="true" />
        {open ? copy.loyalty.memberQrHide : copy.loyalty.memberQrShow}
      </button>
      {open ? (
        <div id="loyalty-qr-panel" className="loyalty-qr__panel">
          {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL drawn here; nothing for next/image to optimise */}
          {image ? <img className="loyalty-qr__image" src={image} alt={copy.loyalty.memberQrLabel} width={220} height={220} /> : failed ? null : <ServingSpinner />}
          {failed ? (
            <p className="checkout-alert" role="alert">
              {copy.loyalty.memberQrFailed}
            </p>
          ) : (
            // In the programme's unit: stempel for a stamp card (QA M2 on #607).
            <p className="loyalty-sheet__note">{note}</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
