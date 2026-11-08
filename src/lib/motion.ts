/**
 * Servana motion tokens for scripted animation (Web Animations API, timers that wait for an exit).
 * Mirrors src/app/motion.css; tests/motion-tokens.test.ts fails when the two differ.
 */
export const motionDuration = {
  press: 120,
  fast: 160,
  base: 240,
  emphasis: 320,
  slow: 480,
  travel: 640,
  ambient: 1600,
  pulse: 1200,
  stagger: 40,
} as const;

export const motionEasing = {
  standard: "cubic-bezier(0.2, 0, 0, 1)",
  enter: "cubic-bezier(0.22, 1, 0.36, 1)",
  exit: "cubic-bezier(0.4, 0, 1, 1)",
  travel: "cubic-bezier(0.65, 0, 0.35, 1)",
  pop: "cubic-bezier(0.34, 1.56, 0.64, 1)",
} as const;

/**
 * Servana Order v2 motion (ORD2-12, Figcraft board 12a). Separate from the tokens above so the classic UI
 * keeps its timings: a v2 screen uses these, a classic screen never does. The curves are the existing
 * `enter` (design "out") and `travel` (design "inOut"). Mirrors the `--motion-v2-*` and `--distance-v2-*`
 * properties in src/app/motion.css; tests/motion-tokens.test.ts fails when the two differ.
 */
export const motionV2 = {
  /** ms: a stepper tap, a small change. */
  instant: 100,
  /** ms: an accordion, an error. */
  quick: 220,
  /** ms: a sheet rising, the next step. */
  base: 280,
  /** ms: a card opening into its dish (the shared photo is `shared`). */
  cardDetail: 300,
  /** ms: the photo that carries over between screens, or flies to the cart. */
  shared: 420,
  /** ms: a changing rupiah amount. */
  amount: 300,
  /** ms: every transition under reduced motion, as a plain fade with no movement. */
  reducedFade: 120,
  /** ms and px: a rejected form shakes twice. */
  shakeDuration: 200,
  shakeCount: 2,
} as const;

/** px: how far a step slides while it fades (1 step) and how far a rejected form shakes. */
export const distanceV2 = { step: 24, shake: 4 } as const;

/** The gallery swipe settles like this spring (design: stiffness 260, damping 28, mass 1, about 400 ms). */
export const gallerySpring = { stiffness: 260, damping: 28, mass: 1, duration: 400 } as const;

/**
 * A spring's step response as a CSS/WAAPI `linear()` easing, because Web Animations has no spring.
 * Underdamped or critically damped; starts at 0 and ends at exactly 1. `steps` is rounded and kept
 * between 2 and 120, so a bad value cannot yield a curve with no points or a huge string.
 */
export function springEasing({ stiffness, damping, mass, duration }: { stiffness: number; damping: number; mass: number; duration: number }, steps = 24) {
  steps = Number.isFinite(steps) ? Math.min(120, Math.max(2, Math.round(steps))) : 24;
  const omega = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const at = (ms: number) => {
    const t = ms / 1000;
    if (zeta < 1) {
      const wd = omega * Math.sqrt(1 - zeta * zeta);
      return 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + ((zeta * omega) / wd) * Math.sin(wd * t));
    }
    return 1 - Math.exp(-omega * t) * (1 + omega * t);
  };
  const points = Array.from({ length: steps }, (_, i) => (i === 0 ? 0 : at((duration * i) / steps)).toFixed(3));
  return `linear(${[...points, "1"].join(", ")})`;
}

/**
 * Kak Servi's reply on the web chat appears word by word (ROB-03c, Figcraft board "ROB gerak chat"). The server has already built
 * and checked the whole reply; this is only how fast the page shows it. Starting values to test: change them here, not in the chat.
 */
export const replyReveal = {
  /** Characters per second on average: each word waits as long as its length takes at this rate. */
  charsPerSecond: 30,
  /** ms: a long reply speeds up so that all its words are shown within this time (about 200 characters at the rate above). */
  maxRevealMs: 6000,
  /** ms: the typing dots show at least this long before the first word, and at most `typingMaxMs` for a long reply. */
  typingMinMs: 400,
  typingMaxMs: 900,
  /** ms of extra typing time per character of the reply, between the two limits above. */
  typingPerCharMs: 5,
} as const;

/** True on the server and when the visitor asked for less motion, so callers skip the animation. */
export function prefersReducedMotion() {
  return typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Ease-out cubic for number tweens, matching the settle of `enter`. */
export function easeOutCubic(progress: number) {
  return 1 - Math.pow(1 - progress, 3);
}
