/** Whether a store's online orders are paused at `now`: a pause with an end time is over once it passes. */
export function isPausedNow(isPaused: boolean, pausedUntil: Date | null, now: Date = new Date()): boolean {
  return isPaused && (!pausedUntil || pausedUntil > now);
}
