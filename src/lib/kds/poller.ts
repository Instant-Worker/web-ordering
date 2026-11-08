/*
 * The kitchen screen refreshes for days on end, so the refresh loop is one place that owns its timer: one
 * pending timeout at most, no overlapping runs, a backoff while the network is down, and `stop` that leaves
 * nothing behind (a run that finishes after `stop` is ignored).
 */

export interface PollerOptions {
  /** Fetches and applies the data; throws when it could not. */
  run: () => Promise<void>;
  intervalMs: number;
  maxBackoffMs: number;
  /** Called after each run with whether it worked and how many failed in a row. */
  onResult?: (ok: boolean, failures: number) => void;
}

export interface Poller {
  start(): void;
  /** Runs now instead of waiting, e.g. when the tablet comes back online. Does nothing while a run is in flight. */
  pollNow(): void;
  stop(): void;
}

export function backoffDelay(failures: number, intervalMs: number, maxBackoffMs: number): number {
  if (failures <= 0) return intervalMs;
  return Math.min(maxBackoffMs, intervalMs * 2 ** Math.min(failures, 10));
}

export function createPoller(options: PollerOptions): Poller {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let inFlight = false;
  let failures = 0;

  const clear = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const schedule = (delay: number) => {
    clear();
    if (running) timer = setTimeout(tick, delay);
  };
  async function tick() {
    timer = null;
    if (!running || inFlight) return;
    inFlight = true;
    let ok = true;
    try {
      await options.run();
    } catch {
      ok = false;
    }
    inFlight = false;
    if (!running) return;
    failures = ok ? 0 : failures + 1;
    options.onResult?.(ok, failures);
    schedule(backoffDelay(failures, options.intervalMs, options.maxBackoffMs));
  }

  return {
    start() {
      if (running) return;
      running = true;
      failures = 0;
      schedule(options.intervalMs);
    },
    pollNow() {
      if (!running || inFlight) return;
      clear();
      void tick();
    },
    stop() {
      running = false;
      clear();
    },
  };
}
