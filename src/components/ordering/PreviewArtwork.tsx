"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { motionV2, prefersReducedMotion } from "@/lib/motion";
import { DefaultArt } from "./DefaultArt";
import type { DishImage, MenuItem } from "@/types/ordering";

/*
 * An animated dish photo has no pause button (owner, 2026-11-05), so it stops on its own: WCAG 2.2.2
 * asks that motion which starts by itself and runs past 5 seconds can be stopped. The photo starts as its
 * still frame, plays only while it is on screen, and returns to the still after 3 loops or 5 seconds,
 * whichever comes first. A guest who asks for reduced motion or Save-Data never sees it play.
 */
export const LOOPS_BEFORE_STILL = 3;
export const STILL_AFTER_MAX_MS = 5000;
/** Photos moving at once on one screen; the rest wait as stills for a free place. */
export const MAX_ACTIVE_ANIMATIONS = 2;

/** How long an animation plays: 3 loops, never past 5 s. Files stored before the length was kept count as 5 s. */
export function stillAfterMs(durationMs?: number) {
  return Math.min(LOOPS_BEFORE_STILL * (durationMs && durationMs > 0 ? durationMs : STILL_AFTER_MAX_MS), STILL_AFTER_MAX_MS);
}

/** Who plays now; `yieldPlace` makes a holder go back to its still. */
const playing = new Map<object, { first: boolean; yieldPlace: () => void }>();
const waiting = new Set<() => void>();

/** A photo the guest opened (the sheet's hero) takes a place from one behind it rather than wait for it. */
function takePlace(holder: object, first: boolean, yieldPlace: () => void) {
  if (playing.has(holder)) return true;
  if (playing.size >= MAX_ACTIVE_ANIMATIONS) {
    const behind = first ? [...playing].find(([, other]) => !other.first) : undefined;
    if (!behind) return false;
    playing.delete(behind[0]);
    behind[1].yieldPlace();
  }
  playing.set(holder, { first, yieldPlace });
  return true;
}

function freePlace(holder: object) {
  if (playing.delete(holder)) for (const retry of [...waiting]) retry();
}

/** True when the browser or the guest asks to spare motion or data. */
function sparesMotion() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return prefersReducedMotion() || connection?.saveData === true;
}

/** still -> loading (the animation is fetched, hidden) -> playing -> fading (back to the still) -> still. */
type Phase = "still" | "loading" | "playing" | "fading";

function useStillAfterLoops(enabled: boolean, durationMs: number | undefined, first: boolean) {
  const [node, setNode] = useState<HTMLSpanElement | null>(null);
  // Identifies this photo in the set of playing ones.
  const [me] = useState(() => ({}));
  const [phase, setPhase] = useState<Phase>("still");
  const [allowed, setAllowed] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const [tabShown, setTabShown] = useState(true);
  // Set once this showing is over; a slide that leaves the screen and comes back plays again.
  const [done, setDone] = useState(false);
  const [retry, setRetry] = useState(0);
  // Counts the times a photo opened by the guest took this one's place.
  const [yielded, setYielded] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const frame = window.requestAnimationFrame(() => setAllowed(!sparesMotion()));
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setAllowed(!sparesMotion());
    query.addEventListener("change", sync);
    return () => {
      window.cancelAnimationFrame(frame);
      query.removeEventListener("change", sync);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !node) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const visible = entry.isIntersecting && entry.intersectionRatio >= 0.5;
        setOnScreen(visible);
        if (!visible) setDone(false);
      },
      { threshold: [0, 0.5] },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, node]);

  useEffect(() => {
    if (!enabled) return;
    const onChange = () => {
      setTabShown(!document.hidden);
      // Coming back to a tab does not restart what it stopped.
      if (document.hidden) setDone(true);
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, [enabled]);

  const wants = enabled && allowed && onScreen && tabShown && !done;
  useEffect(() => {
    if (!wants) return;
    const again = () => setRetry((count) => count + 1);
    if (!takePlace(me, first, () => setYielded((count) => count + 1))) {
      waiting.add(again);
      return () => void waiting.delete(again);
    }
    const frame = window.requestAnimationFrame(() => setPhase("loading"));
    return () => {
      window.cancelAnimationFrame(frame);
      freePlace(me);
      setPhase("still");
    };
  }, [wants, retry, yielded, me, first]);

  useEffect(() => {
    if (phase !== "playing") return;
    const timer = window.setTimeout(() => setPhase("fading"), stillAfterMs(durationMs));
    return () => window.clearTimeout(timer);
  }, [phase, durationMs]);

  useEffect(() => {
    if (phase !== "fading") return;
    // The crossfade runs as long as its CSS says: the shared-photo token.
    const timer = window.setTimeout(() => setDone(true), motionV2.shared);
    return () => window.clearTimeout(timer);
  }, [phase]);

  return {
    setNode,
    phase,
    loaded: () => setPhase((current) => (current === "loading" ? "playing" : current)),
    failed: () => {
      setPhase("still");
      setDone(true);
    },
  };
}

export function PreviewArtwork({
  menuItem,
  image,
  variant = "compact",
  playAnimation = false,
  illustrativeLabel,
  sampleLabel,
  priority = false,
  onStillLoad,
  onStillError,
}: {
  menuItem: MenuItem;
  /** One photo of the gallery; without it the dish's cover photo is shown. */
  image?: DishImage;
  variant?: "compact" | "row" | "feature" | "hero";
  playAnimation?: boolean;
  /** Shown on generated pictures so guests can tell them from merchant photos. */
  illustrativeLabel?: string;
  /** Alt text of the default picture on a large showing (feature, hero); the small ones are decoration. */
  sampleLabel?: string;
  priority?: boolean;
  onStillLoad?: () => void;
  onStillError?: () => void;
}) {
  // A dish without its own photo, or one whose file fails to load, shows the default dish picture (ORD2-15a).
  const [failedStill, setFailedStill] = useState<string | null>(null);
  const own = image?.still ?? (menuItem.hasDishPhoto ? menuItem.imageSrc : "");
  const isDefault = !own || failedStill === own;
  const animatedSrc = image ? image.animated : menuItem.animatedImageSrc;
  const durationMs = image ? image.durationMs : menuItem.images?.[0]?.durationMs;
  const { setNode, phase, loaded, failed } = useStillAfterLoops(playAnimation && Boolean(animatedSrc) && !isDefault, durationMs, variant === "hero");
  const sizes = {
    compact: "66px",
    row: "104px",
    feature: "220px",
    hero: "(max-width: 620px) 100vw, 620px",
  }[variant];

  return (
    <span ref={setNode} className={`preview-artwork preview-artwork--${variant}`}>
      {isDefault ? (
        <DefaultArt kind="dish" art={menuItem.artKind} label={variant === "hero" || variant === "feature" ? sampleLabel : undefined} />
      ) : (
        <Image
          src={own}
          alt={variant === "hero" || variant === "feature" ? (image?.alt ?? menuItem.imageAlt) : ""}
          fill
          priority={priority}
          // A photo staff just picked in Studio is a blob: URL the image optimiser cannot fetch.
          unoptimized={own.startsWith("blob:")}
          sizes={sizes}
          onLoad={onStillLoad}
          onError={() => {
            setFailedStill(own);
            onStillError?.();
          }}
        />
      )}
      {animatedSrc && !isDefault && phase !== "still" ? (
        // Fetched only once the photo is on screen; it fades in over the still and back out, so nothing jumps.
        <Image
          className="preview-artwork__motion"
          data-shown={phase === "playing"}
          src={animatedSrc}
          alt=""
          fill
          unoptimized
          sizes={sizes}
          onLoad={loaded}
          onError={failed}
        />
      ) : null}
      {illustrativeLabel && menuItem.imageSource === "GENERATED" && !isDefault ? (
        <span className="preview-artwork__label">{illustrativeLabel}</span>
      ) : null}
    </span>
  );
}
