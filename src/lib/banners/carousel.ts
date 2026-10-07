/**
 * When the guest menu's banner carousel moves on by itself. Pure, so the timer, the live region and the
 * tests read one rule.
 */

export interface CarouselHolds {
  /** The guest pressed pause. */
  paused: boolean;
  /** A mouse is over the carousel. */
  hovered: boolean;
  /** Keyboard focus is inside it. */
  focused: boolean;
  /** A finger or pen is on it. */
  touching: boolean;
}

/** True while slides change on a timer: more than one slide, motion allowed, and nothing holding it. */
export function autoAdvancing(count: number, reducedMotion: boolean, holds: CarouselHolds): boolean {
  return count > 1 && !reducedMotion && !holds.paused && !holds.hovered && !holds.focused && !holds.touching;
}

/**
 * The track's aria-live. Silent while the timer turns slides, so a screen reader is not interrupted
 * every few seconds; polite whenever it is held, so a change the guest makes is announced.
 */
export function carouselLive(advancing: boolean): "off" | "polite" {
  return advancing ? "off" : "polite";
}
