"use client";

import { Gift, Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import { normalizePhone } from "@/lib/contact";
import { motionDuration, prefersReducedMotion } from "@/lib/motion";
import {
  claimWin,
  fetchWinState,
  playWin,
  winErrorText,
  type GuestWinDraw,
  type GuestWinOffer,
  type GuestWinPrize,
  type GuestWinState,
  type WinResult,
} from "@/lib/ordering/win-campaign";
import { useOrder } from "./OrderProvider";

type WinCopy = ReturnType<typeof useOrder>["copy"]["win"];

const prizeText = (copy: WinCopy, prize: GuestWinPrize, locale: string) =>
  prize.type === "points" ? copy.points(prize.points.toLocaleString(locale === "id" ? "id-ID" : "en-GB")) : copy.voucher(prize.name);

/** How far a finger travels over the card, in card widths, before the rest of it clears. */
const SCRATCH_WIDTHS = 2.2;

/** Waits before asking for the campaign again after a dropped connection or a server error. */
const LOAD_RETRY_MS = [2_000, 6_000, 15_000];

/** A play whose offer was replaced by the server's current one; the new state has taken over the card. */
const REPLACED = "replaced";

/**
 * The cover of a scratch card. It never knows the result: the first touch asks the server to draw,
 * and the card clears once the guest has scratched enough. The Reveal button does the same for
 * keyboard and screen-reader users.
 */
function ScratchCover({ text, onStart, onDone, leaving }: { text: string; onStart: () => void; onDone: () => void; leaving: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const travelled = useRef(0);
  const done = useRef(false);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const ratio = window.devicePixelRatio || 1;
    const { width, height } = element.getBoundingClientRect();
    element.width = Math.round(width * ratio);
    element.height = Math.round(height * ratio);
    context.scale(ratio, ratio);
    // The canvas's CSS colour is the brand colour and --scratch-ink its text colour; reading them back
    // keeps the cover on brand.
    const style = getComputedStyle(element);
    context.fillStyle = style.color;
    context.fillRect(0, 0, width, height);
    context.fillStyle = style.getPropertyValue("--scratch-ink").trim() || "#fff";
    context.font = `800 18px ${style.fontFamily}`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(text, width / 2, height / 2);
  }, [text]);

  const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top, width: rect.width };
  };

  return (
    <canvas
      ref={canvas}
      className={leaving ? "win-scratch__cover win-scratch__cover--leaving" : "win-scratch__cover"}
      aria-hidden="true"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        last.current = point(event);
        onStart();
      }}
      onPointerMove={(event) => {
        const from = last.current;
        const context = canvas.current?.getContext("2d");
        if (!from || !context) return;
        const to = point(event);
        context.globalCompositeOperation = "destination-out";
        context.lineWidth = 38;
        context.lineCap = "round";
        context.beginPath();
        context.moveTo(from.x, from.y);
        context.lineTo(to.x, to.y);
        context.stroke();
        travelled.current += Math.hypot(to.x - from.x, to.y - from.y);
        last.current = to;
        if (!done.current && travelled.current > SCRATCH_WIDTHS * to.width) {
          done.current = true;
          onDone();
        }
      }}
      onPointerUp={() => {
        last.current = null;
      }}
      onPointerCancel={() => {
        last.current = null;
      }}
    />
  );
}

function DrawResult({ draw, orderId, onClaimed }: { draw: GuestWinDraw; orderId: string; onClaimed: (draw: GuestWinDraw) => void }) {
  const { tenant, copy, locale } = useOrder();
  const [phone, setPhone] = useState("");
  const [claiming, setClaiming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prize = prizeText(copy.win, draw.prize, locale);

  if (draw.outcome === "lost") {
    return (
      <div className="win-result win-result--lost">
        <strong>{copy.win.lostTitle}</strong>
        <p>{copy.win.lostBody}</p>
      </div>
    );
  }

  const claim = async (event: FormEvent) => {
    event.preventDefault();
    if (!normalizePhone(phone)) {
      setError(winErrorText(copy.win.errors, "invalid_contact"));
      return;
    }
    setClaiming(true);
    setError(null);
    const result = await claimWin(tenant.slug, orderId, phone);
    setClaiming(false);
    if (result.ok) onClaimed(result.draw);
    else setError(winErrorText(copy.win.errors, result.code));
  };

  const expires = draw.voucherExpiresAt
    ? new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-GB", { day: "numeric", month: "long", year: "numeric" }).format(new Date(draw.voucherExpiresAt))
    : null;
  return (
    <div className="win-result win-result--won">
      <Sparkles size={26} aria-hidden="true" />
      <strong>{copy.win.wonTitle}</strong>
      <p>{copy.win.wonPrize(prize)}</p>
      {draw.prizeStatus === "awarded" ? (
        <>
          {draw.voucherCode ? (
            <p className="win-result__code">
              <span>{copy.win.voucherCode}</span>
              <code>{draw.voucherCode}</code>
              {expires ? <small>{copy.win.validUntil(expires)}</small> : null}
            </p>
          ) : null}
          {/* Points go to the member account; a voucher is the code above, kept on the order's number. */}
          <p className="win-result__note">{draw.prize.type === "points" ? copy.win.pointsCredited : copy.win.savedToPhone}</p>
        </>
      ) : (
        <form className="win-claim" onSubmit={(event) => void claim(event)} noValidate>
          <p>{copy.win.claimLead}</p>
          <label className="text-field">
            <span>{copy.win.claimLabel}</span>
            <input
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={phone}
              onChange={(event) => {
                setPhone(event.target.value);
                setError(null);
              }}
              placeholder="0812…"
              aria-invalid={error ? true : undefined}
              aria-describedby="win-claim-error"
            />
          </label>
          <p id="win-claim-error" className="win-claim__error" role="alert">
            {error}
          </p>
          <button className="primary-button" type="submit" disabled={claiming} aria-busy={claiming}>
            {claiming ? copy.win.claiming : copy.win.claimButton}
          </button>
        </form>
      )}
    </div>
  );
}

type Phase = "covered" | "revealing" | "leaving" | "revealed";

/**
 * What lies under the scratch cover. The result is mounted only once the card is uncovered, so it is
 * not in the page while the card still looks covered; until then scratching shows a plain face.
 */
export function ScratchFace({ draw, phase, orderId, onClaimed }: { draw: GuestWinDraw | null; phase: Phase; orderId: string; onClaimed: (draw: GuestWinDraw) => void }) {
  const { copy } = useOrder();
  const uncovered = phase === "revealed" || phase === "leaving";
  return (
    <div className="win-scratch__face" inert={!uncovered}>
      {draw && uncovered ? (
        <DrawResult draw={draw} orderId={orderId} onClaimed={onClaimed} />
      ) : phase === "revealing" ? (
        <ServingSpinner label={copy.win.revealing} />
      ) : (
        <Gift className="win-scratch__placeholder" size={40} aria-hidden="true" />
      )}
    </div>
  );
}

/**
 * A paid order's prize campaign (ADR-048), under the order status. Shows nothing unless the server
 * offers one or the order already played. Direct Win draws as soon as the card shows; Scratch & Win
 * draws when the guest starts scratching or presses Reveal.
 */
export function WinCampaignCard({ orderId }: { orderId: string }) {
  const { tenant, copy, locale } = useOrder();
  const [offer, setOffer] = useState<GuestWinOffer | null>(null);
  const [draw, setDraw] = useState<GuestWinDraw | null>(null);
  const [phase, setPhase] = useState<Phase>("covered");
  const [error, setError] = useState<string | null>(null);
  // The offered campaign stopped running before the guest played, and no other one replaced it.
  const [closed, setClosed] = useState(false);
  const playing = useRef<Promise<WinResult> | null>(null);
  // The campaign the card shows; the draw names it, so the server plays this one or none.
  const campaignId = useRef<string | null>(null);
  const live = useRef(true);
  // Set below, once `reveal` exists; `play` reloads the state through it when the offer has gone.
  const applyState = useRef<(state: GuestWinState) => void>(() => {});

  // One request per order, however many touches start it; a failed one can be tried again.
  const play = useCallback(() => {
    if (!playing.current) {
      setError(null);
      const offered = campaignId.current;
      playing.current = (offered ? playWin(tenant.slug, orderId, offered) : Promise.resolve<WinResult>({ ok: false, code: "not_eligible" })).then(async (result) => {
        if (result.ok) {
          setDraw(result.draw);
          return result;
        }
        playing.current = null;
        if (result.code === "not_eligible") {
          // The campaign shown ended, filled or was switched off since. Show what the server offers now,
          // if anything, instead of drawing a campaign the guest never saw.
          const fresh = await fetchWinState(tenant.slug, orderId);
          const next = fresh.kind === "state" ? fresh.state : null;
          if (live.current && next && (next.draw || (next.offer && next.offer.campaignId !== offered))) {
            applyState.current(next);
            // The card now shows the new state and runs it; this play is over without an error.
            return { ok: false, code: REPLACED } satisfies WinResult;
          }
          setClosed(true);
        }
        setError(result.code);
        return result;
      });
    }
    return playing.current;
  }, [tenant.slug, orderId]);

  const reveal = useCallback(async () => {
    setPhase("revealing");
    const result = await play();
    if (!result.ok) {
      if (result.code !== REPLACED) setPhase("covered");
      return;
    }
    if (prefersReducedMotion()) {
      setPhase("revealed");
      return;
    }
    // The cover fades on the slow token, then leaves the page.
    setPhase("leaving");
    window.setTimeout(() => setPhase("revealed"), motionDuration.slow);
  }, [play]);

  useEffect(() => {
    applyState.current = (state) => {
      campaignId.current = state.draw?.campaignId ?? state.offer?.campaignId ?? null;
      setOffer(state.draw ?? state.offer);
      setError(null);
      setClosed(false);
      if (state.draw) {
        setDraw(state.draw);
        setPhase("revealed");
      } else {
        setPhase("covered");
        // Direct Win: the draw runs as soon as the card can show its result.
        if (state.offer?.kind === "direct") void reveal();
      }
    };
  }, [reveal]);

  useEffect(() => {
    live.current = true;
    let attempt = 0;
    let timer: number | undefined;
    let waiting = false;
    // A dropped connection must not hide a prize the guest is still owed (an unclaimed win): ask again
    // a few times, and once more when the browser is back online.
    const load = () => {
      waiting = false;
      void fetchWinState(tenant.slug, orderId).then((result) => {
        if (!live.current) return;
        if (result.kind === "state") applyState.current(result.state);
        else if (result.kind === "failed") {
          waiting = true;
          if (attempt < LOAD_RETRY_MS.length) timer = window.setTimeout(load, LOAD_RETRY_MS[attempt++]);
        }
      });
    };
    const online = () => {
      if (!waiting) return;
      window.clearTimeout(timer);
      load();
    };
    load();
    window.addEventListener("online", online);
    return () => {
      live.current = false;
      window.clearTimeout(timer);
      window.removeEventListener("online", online);
    };
  }, [tenant.slug, orderId]);

  const direct = offer?.kind === "direct";

  if (!offer) return null;
  const errorText = error ? winErrorText(copy.win.errors, error) : null;
  const uncovered = phase === "revealed" || phase === "leaving";

  return (
    <section className="win-card" aria-labelledby="win-card-title">
      <p className="eyebrow">
        <Gift size={14} aria-hidden="true" /> {copy.win.eyebrow}
      </p>
      <h2 id="win-card-title">{offer.campaignName}</h2>
      <p className="win-card__prize">{copy.win.prize(prizeText(copy.win, offer.prize, locale))}</p>
      {/* Announces the result once it is uncovered; the card face itself is inert until then. */}
      <p className="sr-only" role="status">
        {draw && uncovered ? (draw.outcome === "won" ? copy.win.wonTitle : copy.win.lostTitle) : ""}
      </p>
      {closed ? null : direct ? (
        draw && uncovered ? (
          <div className="win-direct">
            <DrawResult draw={draw} orderId={orderId} onClaimed={setDraw} />
          </div>
        ) : errorText ? (
          <button className="secondary-button" type="button" onClick={() => void reveal()}>
            {copy.win.retry}
          </button>
        ) : (
          <ServingSpinner label={copy.win.drawing} />
        )
      ) : (
        <>
          <div className="win-scratch" role="group" aria-label={copy.win.scratchLabel} data-phase={phase}>
            <ScratchFace draw={draw} phase={phase} orderId={orderId} onClaimed={setDraw} />
            {phase !== "revealed" ? <ScratchCover text={copy.win.scratchCover} onStart={() => void play()} onDone={() => void reveal()} leaving={phase === "leaving"} /> : null}
          </div>
          {phase === "covered" || phase === "revealing" ? (
            <>
              <p className="win-card__hint">{copy.win.scratchHint}</p>
              <button className="secondary-button" type="button" onClick={() => void reveal()} disabled={phase === "revealing"} aria-busy={phase === "revealing"}>
                {phase === "revealing" ? copy.win.revealing : copy.win.reveal}
              </button>
            </>
          ) : null}
        </>
      )}
      {errorText ? (
        <p className="checkout-alert" role="alert">
          {errorText}
        </p>
      ) : null}
    </section>
  );
}
