"use client";

import QRCode from "qrcode";
import { AlertCircle, Check, ChevronRight, CircleHelp, Copy, Download, Landmark } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PAY_BANK_NAMES, payMethodOf } from "@/lib/payments/pay-methods";
import type { OrderingCopy } from "@/lib/ordering/copy";

type Words = OrderingCopy["payWait"];

const WALLET_NAMES: Record<string, string> = { dana: "DANA", ovo: "OVO", shopeepay: "ShopeePay" };
const VA_TABS = ["mbanking", "atm", "ibanking"] as const;

/** The mm:ss left until `expiresAt`, or null once it has passed. Plain text, so a screen reader is not read a tick every second. */
function useCountdown(expiresAt: string | null | undefined): string | null | undefined {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!expiresAt) return;
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [expiresAt]);
  if (!expiresAt || now === null) return undefined;
  const left = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
  if (left === 0) return null;
  return `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;
}

/** The QRIS of a Servana Pay payment, drawn here; the server alone decides it is paid, and the page keeps asking it. */
function QrCode({ qrString, label, hint, save }: { qrString: string; label: string; hint: string; save: string }) {
  const [drawn, setDrawn] = useState<{ text: string; url: string } | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(qrString, { margin: 1, width: 360, errorCorrectionLevel: "M" })
      .then((url) => live && setDrawn({ text: qrString, url }))
      .catch(() => live && setDrawn(null));
    return () => {
      live = false;
    };
  }, [qrString]);
  const ready = drawn && drawn.text === qrString ? drawn.url : null;
  return (
    <section className="pay-wait__card pay-wait__qr" aria-label={label}>
      {ready ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="pay-wait__qr-image" src={ready} alt={label} width={260} height={260} />
      ) : (
        <div className="pay-wait__qr-image" aria-hidden="true" />
      )}
      <p className="pay-wait__hint">{hint}</p>
      {ready ? (
        <a className="secondary-button" href={ready} download="qris.png">
          <Download size={18} aria-hidden="true" /> {save}
        </a>
      ) : null}
    </section>
  );
}

/** A value the guest copies; the result is announced, not only shown. */
function CopyField({ label, value, shown, words, copyLabel }: { label: string; value: string; shown: string; words: Words; copyLabel: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="pay-wait__field">
      <div>
        <span className="pay-wait__field-label">{label}</span>
        <strong className="pay-wait__field-value">{shown}</strong>
      </div>
      <button
        type="button"
        className="pay-wait__copy"
        aria-label={copyLabel}
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
          }, () => undefined);
        }}
      >
        {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
        {copied ? words.copied : words.copy}
      </button>
      <span className="pay-wait__sr" role="status">{copied ? `${words.copied}: ${label}` : ""}</span>
    </div>
  );
}

function Steps({ title, steps }: { title: string; steps: readonly string[] }) {
  return (
    <>
      <h2 className="pay-wait__title"><CircleHelp size={16} aria-hidden="true" /> {title}</h2>
      <ol className="pay-wait__steps">{steps.map((step) => <li key={step}>{step}</li>)}</ol>
    </>
  );
}

function VaGuide({ words, total }: { words: Words; total: string }) {
  const [tab, setTab] = useState<(typeof VA_TABS)[number]>("mbanking");
  return (
    <section className="pay-wait__card">
      <h2 className="pay-wait__title"><CircleHelp size={16} aria-hidden="true" /> {words.howTitle}</h2>
      <div
        className="pay-wait__tabs"
        role="tablist"
        aria-label={words.vaTabsLabel}
        onKeyDown={(event) => {
          const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
          if (!step) return;
          event.preventDefault();
          const next = VA_TABS[(VA_TABS.indexOf(tab) + step + VA_TABS.length) % VA_TABS.length];
          setTab(next);
          document.getElementById(`pay-wait-tab-${next}`)?.focus();
        }}
      >
        {VA_TABS.map((key) => (
          <button key={key} id={`pay-wait-tab-${key}`} type="button" role="tab" aria-selected={tab === key} aria-controls="pay-wait-panel" tabIndex={tab === key ? 0 : -1} onClick={() => setTab(key)}>
            {words.vaTabs[key]}
          </button>
        ))}
      </div>
      <div id="pay-wait-panel" role="tabpanel" aria-labelledby={`pay-wait-tab-${tab}`}>
        <ol className="pay-wait__steps">{words.vaSteps[tab](total).map((step) => <li key={step}>{step}</li>)}</ol>
      </div>
    </section>
  );
}

/** The method as a guest names it ("QRIS", "Virtual account BCA", "OVO"), or null when the code is not one Servana Pay takes. */
export function payMethodName(method: string | null | undefined, words: Words, cardLabel: string): string | null {
  if (!method) return null;
  const code = payMethodOf(method) ?? method;
  if (code === "qris") return words.methodQris;
  if (code === "card") return cardLabel;
  if (code.startsWith("va_")) return `${words.methodVa} ${((PAY_BANK_NAMES as Record<string, string>)[code.slice(3)] ?? code.slice(3).toUpperCase())}`;
  if (code.startsWith("ewallet_")) return WALLET_NAMES[code.slice(8)] ?? code.slice(8).toUpperCase();
  return null;
}

/** How long "Saya sudah bayar" waits after an answer that was not "paid", so it is not pressed in a loop. */
export const CHECK_COOLDOWN_SECONDS = 30;

/** What one press came to; "paid" and "ended" change the page itself, so the button has nothing to say for them. */
export type ManualCheckAnswer = "paid" | "ended" | "pending" | "failed" | "limited";

/**
 * "Saya sudah bayar": asks the server to check with the gateway now, for a guest who paid and sees the page still waiting.
 * It only asks. The page changes when the server says the payment arrived, never because this was pressed.
 */
export function ManualCheck({ words, orderNo, onCheck, main, onLeave }: { words: Words["check"]; orderNo: string; onCheck: () => Promise<ManualCheckAnswer>; main?: boolean; onLeave?: () => void }) {
  const [phase, setPhase] = useState<"idle" | "checking" | "pending" | "failed" | "limited">("idle");
  const [wait, setWait] = useState(0);
  const busy = useRef(false);
  useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setWait((seconds) => seconds - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [wait]);
  const blocked = phase === "checking" || wait > 0;
  async function press() {
    if (busy.current || blocked) return;
    busy.current = true;
    setPhase("checking");
    const answer = await onCheck();
    busy.current = false;
    if (answer === "paid" || answer === "ended") return setPhase("idle");
    setPhase(answer);
    setWait(answer === "limited" ? 0 : CHECK_COOLDOWN_SECONDS);
  }
  const label = phase === "checking" ? words.checking : wait > 0 ? words.again(wait) : phase === "failed" ? words.retry : words.button;
  return (
    <section className={main ? "pay-wait__card pay-wait__check pay-wait__check--main" : "pay-wait__card pay-wait__check"}>
      <button type="button" className={main ? "primary-button" : "secondary-button"} aria-disabled={blocked || undefined} aria-busy={phase === "checking" || undefined} onClick={() => void press()}>
        {label}
      </button>
      {phase === "idle" ? <p className="pay-wait__hint">{words.hint}</p> : null}
      <div role="status" aria-live="polite" className="pay-wait__check-note">
        {phase === "checking" ? <p className="checkout-alert checkout-alert--notice">{words.checkingNote}</p> : null}
        {phase === "pending" ? <p className="checkout-alert checkout-alert--notice"><AlertCircle size={17} aria-hidden="true" />{words.notYet(orderNo)}</p> : null}
        {phase === "failed" ? <p className="checkout-alert" role="alert"><AlertCircle size={17} aria-hidden="true" />{words.failed}</p> : null}
        {phase === "limited" ? <p className="checkout-alert checkout-alert--notice"><AlertCircle size={17} aria-hidden="true" />{words.limited}</p> : null}
      </div>
      {main && onLeave ? (
        <div className="pay-wait__check-links">
          <button type="button" className="text-button" onClick={onLeave}>{words.change}</button>
          <button type="button" className="text-button" onClick={onLeave}>{words.cancel}</button>
        </div>
      ) : null}
    </section>
  );
}

export type PayWaitingProps = {
  words: Words;
  storeName: string;
  orderNo: string;
  orderLabel: string;
  total: string;
  /** The gateway: Servana Pay shows the payment here; Midtrans reopens its own page. */
  provider: "servana_pay" | "midtrans" | string;
  method: string | null | undefined;
  token: string | null | undefined;
  redirectUrl: string | null | undefined;
  expiresAt: string | null | undefined;
  deadline: string | null;
  /** A card payment's form (CardPay), drawn inside the frame. */
  children?: React.ReactNode;
  /** The card method's name in the pill. */
  cardLabel?: string;
  /** "Saya sudah bayar": asks the server to check the payment now. Shown for QRIS, virtual account and e-wallet while time is left. */
  onCheck?: () => Promise<ManualCheckAnswer>;
  /** Midtrans only: reopens its payment page. */
  resume?: { label: string; busy: boolean; failed: string | null; onResume: () => void };
};

/**
 * The page of an order waiting for its online payment (PAY-13 design `board.png`): one frame for QRIS, virtual account
 * and e-wallet. A coloured head with the total and the time left, a card with what to do, and a numbered guide. It
 * only shows; the order page keeps asking the server, which alone says the payment arrived (ADR-034).
 */
export function PayWaiting({ words, storeName, orderNo, orderLabel, total, provider, method, token, redirectUrl, expiresAt, deadline, resume, children, cardLabel, onCheck }: PayWaitingProps) {
  const left = useCountdown(expiresAt);
  // `method` is the Order catalog code the guest chose (`qris`, `va_bca`, `ovo`); Pay's own code (`ewallet_ovo`) is read too.
  const code = method ? (payMethodOf(method) ?? method) : "qris";
  const isVa = code.startsWith("va_");
  const isWallet = code.startsWith("ewallet_");
  const isQr = code === "qris";
  const isCard = code === "card";
  const bank = isVa ? ((PAY_BANK_NAMES as Record<string, string>)[code.slice(3)] ?? code.slice(3).toUpperCase()) : "";
  const wallet = isWallet ? (WALLET_NAMES[code.slice(8)] ?? code.slice(8).toUpperCase()) : "";
  const pay = provider === "servana_pay" && !!token;
  const methodLabel = isVa ? words.methodVa : isWallet ? wallet : isQr ? words.methodQris : isCard ? (cardLabel ?? "") : "";
  const canOpen = !!redirectUrl?.startsWith("https://");

  return (
    <main className="pay-wait">
      <header className="pay-wait__head">
        <div className="pay-wait__pills">
          <span>{storeName}</span>
          {provider === "servana_pay" && methodLabel ? <span>{methodLabel}</span> : null}
        </div>
        <h1 className="pay-wait__no" aria-label={`${orderLabel} ${orderNo}`}>{orderNo}</h1>
        <p className="pay-wait__total-label">{isVa ? words.exactLabel : words.totalLabel}</p>
        <p className="pay-wait__total">{total}</p>
        {deadline ? (
          <p className="pay-wait__clock">
            <span className="pay-wait__dot" aria-hidden="true" />
            {left === null ? words.deadlineOver : left ? words.deadline(deadline, left) : words.deadline(deadline, "…")}
          </p>
        ) : null}
      </header>

      {pay && isQr ? (
        <>
          <QrCode qrString={token} label={words.qrLabel(total)} hint={words.qrHint} save={words.qrSave} />
          <section className="pay-wait__card">
            <Steps title={words.qrTitle} steps={words.qrSteps(total)} />
            <p className="pay-wait__note">{words.qrWarn(orderNo)}</p>
          </section>
        </>
      ) : null}

      {pay && isVa ? (
        <>
          <section className="pay-wait__card" aria-label={words.vaTitle(bank)}>
            <h2 className="pay-wait__bank pay-wait__title"><Landmark size={16} aria-hidden="true" /> {words.vaTitle(bank)}</h2>
            <CopyField label={words.vaNumber} value={token} shown={token.replace(/(\d{4})(?=\d)/g, "$1 ")} words={words} copyLabel={words.copyNumber} />
            <CopyField label={words.vaAmount} value={total.replace(/\D/g, "")} shown={total} words={words} copyLabel={words.copyAmount} />
            <p className="pay-wait__note">{words.vaWarn}</p>
          </section>
          <VaGuide words={words} total={total} />
        </>
      ) : null}

      {pay && isWallet ? (
        <>
          {canOpen ? (
            <section className="pay-wait__card">
              <a className="primary-button" href={redirectUrl!}>{words.walletOpen(wallet)} <ChevronRight size={19} aria-hidden="true" /></a>
              <p className="pay-wait__hint">{words.walletHint(wallet)}</p>
            </section>
          ) : null}
          <section className="pay-wait__card">
            <Steps title={words.walletTitle(wallet)} steps={canOpen ? words.walletSteps(wallet, total) : words.walletPushSteps(wallet, total)} />
            {canOpen ? <p className="pay-wait__note">{words.walletWarn(wallet)}</p> : null}
          </section>
        </>
      ) : null}

      {pay && isCard ? <section className="pay-wait__card">{children}</section> : null}

      {pay && !isCard && onCheck && left !== null ? <ManualCheck words={words.check} orderNo={orderNo} onCheck={onCheck} main={isQr || isVa} onLeave={() => window.history.back()} /> : null}

      {provider === "midtrans" && token && resume ? (
        <section className="pay-wait__card">
          {resume.failed ? <p className="checkout-alert" role="alert">{resume.failed}</p> : null}
          <button className="primary-button" type="button" onClick={resume.onResume} disabled={resume.busy} aria-busy={resume.busy}>
            {resume.label} <ChevronRight size={19} aria-hidden="true" />
          </button>
        </section>
      ) : null}

      <p className="pay-wait__status" role="status"><span className="pay-wait__dot" aria-hidden="true" /> {words.status}</p>
    </main>
  );
}
