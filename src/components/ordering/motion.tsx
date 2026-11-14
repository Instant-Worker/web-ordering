"use client";

import { useEffect, useRef, useState } from "react";
import { formatIdr } from "@/lib/ordering/cart";
import { cartFly, easeOutCubic, flightPoint, motionDuration, motionEasing, prefersReducedMotion } from "@/lib/motion";

export { prefersReducedMotion };

type LandingEvent = "begin" | "land";
const landingListeners = new Set<(event: LandingEvent) => void>();
const emit = (event: LandingEvent) => landingListeners.forEach((listener) => listener(event));
let airborne = 0;

const cartIcon = () => document.querySelector<HTMLElement>("[data-cart-icon]");
const onScreen = (rect: DOMRect) => rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth;

/** The cart icon pops and two rings spread; with reduced motion the icon and the amount only fade back in. */
function pulseCart(reduced: boolean) {
  const icon = cartIcon();
  if (!icon) return;
  if (reduced) {
    const fade = [{ opacity: 0.4 }, { opacity: 1 }];
    icon.animate(fade, { duration: motionDuration.fast });
    document.querySelector(".cart-bar__total")?.animate(fade, { duration: motionDuration.fast });
    return;
  }
  icon.animate(
    [
      { transform: "scale(1)" },
      { transform: `scale(${cartFly.impactScale})`, offset: 0.35 },
      { transform: `scale(${cartFly.impactDip})`, offset: 0.7 },
      { transform: "scale(1)" },
    ],
    { duration: cartFly.impact, easing: motionEasing.pop },
  );
  cartFly.ringTo.forEach((to, i) => {
    const ring = document.createElement("span");
    ring.className = "cart-ring";
    ring.setAttribute("aria-hidden", "true");
    icon.appendChild(ring);
    const animation = ring.animate(
      [
        { opacity: cartFly.ringOpacity, transform: `scale(${cartFly.ringFrom})` },
        { opacity: 0, transform: `scale(${to})` },
      ],
      { duration: cartFly.ringDuration[i], delay: cartFly.ringDelay[i], easing: motionEasing.enter, fill: "backwards" },
    );
    animation.onfinish = animation.oncancel = () => ring.remove();
  });
}

/** The first frame of a GIF on a canvas, so the flying copy holds still (T-KB-103). Null when the image cannot be read. */
function stillFrame(src: string, width: number, height: number): Promise<HTMLCanvasElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) return resolve(null);
      // Cover the box like `background-size: cover`.
      const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
      context.drawImage(image, (width - image.naturalWidth * scale) / 2, (height - image.naturalHeight * scale) / 2, image.naturalWidth * scale, image.naturalHeight * scale);
      resolve(canvas);
    };
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

/**
 * "Tambah ke keranjang": the dish photo (the cover, held still) lifts, flies in an arc to the cart icon and the icon
 * pops (ORD-13; every timing is in `cartFly`). Purely decorative: the copies are aria-hidden, nothing waits on them,
 * a next tap flies another photo (three at most), and with the cart out of sight the photo fades where it is.
 * Reduced motion: no flight, the icon and amount change in `motionDuration.fast`. The cart bar learns of the landing
 * through `useCartLanding`, which holds its numbers until then.
 */
export function flyToCart(from: HTMLElement, imageSrc: string | null) {
  emit("begin");
  if (prefersReducedMotion()) {
    emit("land");
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => pulseCart(true)));
    return;
  }
  if (airborne >= cartFly.maxInFlight) {
    emit("land");
    pulseCart(false);
    return;
  }
  airborne += 1;

  const photo = from.closest(".item-sheet, .dish-row, article, aside, li")?.querySelector<HTMLElement>(".preview-artwork");
  const photoRect = photo?.getBoundingClientRect();
  const start = photoRect && onScreen(photoRect) ? photoRect : from.getBoundingClientRect();
  const width = Math.round(start.width);
  const height = Math.round(start.height);
  const gif = imageSrc !== null && /\.gif(?:[?#]|$)|^data:image\/gif/i.test(imageSrc);

  const run = (still: HTMLCanvasElement | null) => {
    const copies = [...cartFly.trailOpacity, 1].map((opacity, index, all) => {
      const copy = document.createElement("span");
      copy.className = "fly-to-cart";
      copy.setAttribute("aria-hidden", "true");
      copy.style.cssText = `left:${start.left}px;top:${start.top}px;width:${width}px;height:${height}px;opacity:${opacity}`;
      // A dish without a photo flies as a tile in the brand colour (globals.css).
      if (still) {
        const frame = document.createElement("canvas");
        frame.width = width;
        frame.height = height;
        frame.getContext("2d")?.drawImage(still, 0, 0);
        copy.appendChild(frame);
      }
      else if (imageSrc && !gif) copy.style.backgroundImage = `url("${imageSrc}")`;
      document.body.appendChild(copy);
      return { copy, opacity, delay: (all.length - 1 - index) * cartFly.trailLag };
    });
    let plan: { dx: number; dy: number; scale: number; bulge: number } | null | undefined;
    let remaining = copies.length;
    const finish = (main: boolean, copy: HTMLElement) => {
      copy.remove();
      if (--remaining === 0) airborne -= 1;
      if (main) emit("land");
    };

    copies.forEach(({ copy, opacity, delay }, index) => {
      const main = index === copies.length - 1;
      const lift = copy.animate(
        [
          { transform: "translate(0, 0) scale(1) rotate(0deg)", boxShadow: "0 0 0 rgb(0 0 0 / 0)" },
          { transform: `translate(0, -${cartFly.liftRise}px) scale(${cartFly.liftScale}) rotate(${cartFly.liftTilt}deg)`, boxShadow: "0 16px 26px rgb(0 0 0 / 0.3)" },
        ],
        { duration: cartFly.lift, delay, easing: motionEasing.enter, fill: "both" },
      );
      lift.onfinish = () => {
        if (plan === undefined) {
          // The cart bar is measured now, not at the tap: on the first dish it has only just arrived.
          const target = cartIcon()?.getBoundingClientRect();
          if (target && onScreen(target)) {
            const dx = target.left + target.width / 2 - (start.left + start.width / 2);
            const dy = target.top + target.height / 2 - (start.top + start.height / 2);
            const midX = start.left + start.width / 2 + dx / 2;
            plan = { dx, dy, scale: target.width / Math.max(width, height), bulge: midX + cartFly.bulge > window.innerWidth - 8 ? -cartFly.bulge : cartFly.bulge };
          } else plan = null;
        }
        if (!plan) {
          const fade = copy.animate([{ opacity }, { opacity: 0 }], { duration: motionDuration.base, fill: "forwards" });
          fade.onfinish = fade.oncancel = () => finish(main, copy);
          return;
        }
        const { dx, dy, scale, bulge } = plan;
        const frames = Array.from({ length: cartFly.pathSteps + 1 }, (_, i) => {
          const k = i / cartFly.pathSteps;
          const { x, y } = flightPoint(k, dx, dy, bulge);
          return {
            offset: k,
            transform: `translate(${x}px, ${y}px) scale(${cartFly.liftScale + (scale - cartFly.liftScale) * k}) rotate(${cartFly.liftTilt + (cartFly.landTilt - cartFly.liftTilt) * k}deg)`,
            boxShadow: "0 10px 16px rgb(0 0 0 / 0.2)",
          };
        });
        const flight = copy.animate(frames, { duration: cartFly.fly, easing: "linear", fill: "forwards" });
        flight.onfinish = flight.oncancel = () => finish(main, copy);
      };
      lift.oncancel = () => finish(main, copy);
    });
  };

  if (gif && imageSrc) void stillFrame(imageSrc, width, height).then(run);
  else run(null);
}

/**
 * The cart bar's numbers, held at what they were while a dish is still in the air, so the count and the amount
 * move when the photo lands, not when the finger lifts. `note` is the screen reader line for the landing.
 * An empty cart has no old numbers worth holding: the bar would read "0 item, Rp0" for the whole flight and look as
 * if the tap did nothing (#1389), so the first dish shows its real numbers at once.
 */
export function useCartLanding(quantity: number, total: number, note: string) {
  const latest = useRef({ quantity, total });
  const [held, setHeld] = useState<{ quantity: number; total: number } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    latest.current = { quantity, total };
  });
  useEffect(() => {
    let timer = 0;
    const listener = (event: LandingEvent) => {
      if (event === "begin") {
        setHeld((current) => current ?? latest.current);
        return;
      }
      setHeld(null);
      setAnnouncement(note);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setAnnouncement(""), cartFly.settle);
    };
    landingListeners.add(listener);
    return () => {
      landingListeners.delete(listener);
      window.clearTimeout(timer);
    };
  }, [note]);
  const old = held && held.quantity > 0 ? held : null;
  return { quantity: old?.quantity ?? quantity, total: old?.total ?? total, announcement };
}

/** Rupiah amount that counts to its new value, so a changing total is noticed. */
export function AnimatedRupiah({ value, duration = motionDuration.slow }: { value: number; duration?: number }) {
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);

  useEffect(() => {
    const from = shownRef.current;
    if (from === value) return;
    if (prefersReducedMotion()) {
      const frame = window.requestAnimationFrame(() => {
        shownRef.current = value;
        setShown(value);
      });
      return () => window.cancelAnimationFrame(frame);
    }
    const startedAt = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased = easeOutCubic(progress);
      const next = Math.round(from + (value - from) * eased);
      shownRef.current = next;
      setShown(next);
      if (progress < 1) frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
  }, [value, duration]);

  return <span className="animated-number">{formatIdr(shown)}</span>;
}

/**
 * Keeps a closing element mounted long enough to play its exit animation.
 * Returns `closing` for the class name and `close` to start it.
 */
export function useExit(onDone: () => void, duration: number = motionDuration.base) {
  const [closing, setClosing] = useState(false);
  const doneRef = useRef(onDone);
  useEffect(() => {
    doneRef.current = onDone;
  }, [onDone]);

  function close() {
    if (closing) return;
    if (prefersReducedMotion()) {
      doneRef.current();
      return;
    }
    setClosing(true);
    window.setTimeout(() => doneRef.current(), duration);
  }

  return { closing, close };
}
