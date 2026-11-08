/*
 * Keeps a kitchen tablet's screen awake with the Screen Wake Lock API. The browser drops the lock whenever the
 * tab is hidden, so it is asked for again when the tab is visible. Where the API is missing or refuses, the
 * state says so and the screen shows how to set the tablet itself.
 */

export type WakeLockState = "active" | "inactive" | "unsupported";

interface Sentinel {
  release(): Promise<void>;
  addEventListener(type: "release", listener: () => void): void;
}
interface WakeLockNavigator {
  wakeLock?: { request(type: "screen"): Promise<Sentinel> };
}
interface VisibilityDocument {
  visibilityState: string;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export function createWakeLock(nav: WakeLockNavigator, doc: VisibilityDocument, onChange: (state: WakeLockState) => void) {
  let sentinel: Sentinel | null = null;
  let started = false;
  let requesting = false;

  async function acquire() {
    if (!started || requesting || sentinel || doc.visibilityState !== "visible" || !nav.wakeLock) return;
    requesting = true;
    try {
      const lock = await nav.wakeLock.request("screen");
      if (!started) {
        await lock.release().catch(() => undefined);
        return;
      }
      sentinel = lock;
      lock.addEventListener("release", () => {
        if (sentinel === lock) sentinel = null;
        if (started) onChange("inactive");
      });
      onChange("active");
    } catch {
      onChange("inactive");
    } finally {
      requesting = false;
    }
  }
  const onVisible = () => {
    if (doc.visibilityState === "visible") void acquire();
  };

  return {
    start() {
      if (started) return;
      started = true;
      if (!nav.wakeLock) {
        onChange("unsupported");
        return;
      }
      doc.addEventListener("visibilitychange", onVisible);
      void acquire();
    },
    stop() {
      if (!started) return;
      started = false;
      doc.removeEventListener("visibilitychange", onVisible);
      const lock = sentinel;
      sentinel = null;
      void lock?.release().catch(() => undefined);
    },
  };
}
