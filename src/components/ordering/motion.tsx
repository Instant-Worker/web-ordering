"use client";

import { useEffect, useRef, useState } from "react";
import { formatIdr } from "@/lib/ordering/cart";
import { easeOutCubic, motionDuration, motionEasing, prefersReducedMotion } from "@/lib/motion";

export { prefersReducedMotion };

/**
 * Flies a small copy of the dish photo from the button that added it to the
 * cart bar, so guests see where the dish went. Purely decorative.
 */
export function flyToCart(from: HTMLElement, imageSrc: string | null) {
  if (prefersReducedMotion()) return;
  const start = from.getBoundingClientRect();
  const target = document.querySelector<HTMLElement>(".cart-bar")?.getBoundingClientRect();
  const endX = target ? target.left + 34 : window.innerWidth / 2;
  const endY = target ? target.top + target.height / 2 : window.innerHeight - 44;
  const size = 40;
  const startX = start.left + start.width / 2;
  const startY = start.top + start.height / 2;

  const dot = document.createElement("span");
  dot.className = "fly-to-cart";
  dot.setAttribute("aria-hidden", "true");
  dot.style.width = `${size}px`;
  dot.style.height = `${size}px`;
  dot.style.left = `${startX - size / 2}px`;
  dot.style.top = `${startY - size / 2}px`;
  // A dish without a photo flies as a dot in the brand colour (globals.css).
  if (imageSrc) dot.style.backgroundImage = `url("${imageSrc}")`;
  document.body.appendChild(dot);

  const dx = endX - startX;
  const dy = endY - startY;
  const lift = Math.min(-60, dy * -0.25);
  const animation = dot.animate(
    [
      { transform: "translate(0, 0) scale(0.6)", opacity: 0 },
      { transform: `translate(${dx * 0.35}px, ${lift}px) scale(1.05)`, opacity: 1, offset: 0.35 },
      { transform: `translate(${dx}px, ${dy}px) scale(0.35)`, opacity: 0.6 },
    ],
    { duration: motionDuration.travel, easing: motionEasing.travel },
  );
  animation.onfinish = () => dot.remove();
  animation.oncancel = () => dot.remove();
}

/** Rupiah amount that counts to its new value, so a changing total is noticed. */
export function AnimatedRupiah({ value }: { value: number }) {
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
    const duration = motionDuration.slow;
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
  }, [value]);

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
