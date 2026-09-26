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
  stagger: 40,
} as const;

export const motionEasing = {
  standard: "cubic-bezier(0.2, 0, 0, 1)",
  enter: "cubic-bezier(0.22, 1, 0.36, 1)",
  exit: "cubic-bezier(0.4, 0, 1, 1)",
  travel: "cubic-bezier(0.65, 0, 0.35, 1)",
  pop: "cubic-bezier(0.34, 1.56, 0.64, 1)",
} as const;

export type MotionDuration = keyof typeof motionDuration;

/** True on the server and when the visitor asked for less motion, so callers skip the animation. */
export function prefersReducedMotion() {
  return typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Ease-out cubic for number tweens, matching the settle of `enter`. */
export function easeOutCubic(progress: number) {
  return 1 - Math.pow(1 - progress, 3);
}
