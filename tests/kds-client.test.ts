import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChime, type AudioContextLike } from "@/lib/kds/chime";
import { backoffDelay, createPoller } from "@/lib/kds/poller";
import { createWakeLock, type WakeLockState } from "@/lib/kds/wake-lock";

/* The kitchen screen stays on for days (FASE3-01): its refresh loop, screen lock and sound must start, stop and leave nothing behind. */

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("KDS refresh loop", () => {
  it("runs on the interval, never overlaps, and leaves no timer after stop", async () => {
    let calls = 0;
    const poller = createPoller({ run: async () => void (calls += 1), intervalMs: 10_000, maxBackoffMs: 60_000 });
    poller.start();
    poller.start(); // a second start must not add a second timer
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toBe(4);
    poller.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(4);
  });

  it("backs off while the server is down and recovers on the first good run", async () => {
    let fail = true;
    const seen: [boolean, number][] = [];
    const poller = createPoller({
      run: async () => {
        if (fail) throw new Error("offline");
      },
      intervalMs: 10_000,
      maxBackoffMs: 60_000,
      onResult: (ok, failures) => seen.push([ok, failures]),
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(10_000); // fails, next in 20 s
    await vi.advanceTimersByTimeAsync(20_000); // fails, next in 40 s
    expect(seen).toEqual([[false, 1], [false, 2]]);
    fail = false;
    await vi.advanceTimersByTimeAsync(40_000);
    expect(seen.at(-1)).toEqual([true, 0]);
    poller.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("caps the backoff", () => {
    expect(backoffDelay(0, 10_000, 60_000)).toBe(10_000);
    expect(backoffDelay(1, 10_000, 60_000)).toBe(20_000);
    expect(backoffDelay(9, 10_000, 60_000)).toBe(60_000);
  });

  it("ignores a run that finishes after stop, and does not start a second run while one is in flight", async () => {
    let release: () => void = () => undefined;
    let calls = 0;
    const onResult = vi.fn();
    const poller = createPoller({
      run: () => {
        calls += 1;
        return new Promise<void>((resolve) => (release = resolve));
      },
      intervalMs: 10_000,
      maxBackoffMs: 60_000,
      onResult,
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(10_000);
    poller.pollNow();
    expect(calls).toBe(1);
    poller.stop();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(onResult).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not pile up timers over many restarts", () => {
    for (let i = 0; i < 500; i += 1) {
      const poller = createPoller({ run: async () => undefined, intervalMs: 10_000, maxBackoffMs: 60_000 });
      poller.start();
      poller.stop();
    }
    expect(vi.getTimerCount()).toBe(0);
  });
});

function fakeDocument(visible = true) {
  const listeners = new Set<() => void>();
  return {
    visibilityState: visible ? "visible" : "hidden",
    addEventListener: (_: "visibilitychange", fn: () => void) => void listeners.add(fn),
    removeEventListener: (_: "visibilitychange", fn: () => void) => void listeners.delete(fn),
    set(visibleNow: boolean) {
      this.visibilityState = visibleNow ? "visible" : "hidden";
      listeners.forEach((fn) => fn());
    },
    count: () => listeners.size,
  };
}
function fakeWakeLockNavigator() {
  const locks: { released: boolean; release: () => Promise<void>; addEventListener: (t: "release", fn: () => void) => void; fire: () => void }[] = [];
  return {
    locks,
    wakeLock: {
      request: async () => {
        let onRelease = () => undefined as void;
        const lock = {
          released: false,
          release: async () => {
            lock.released = true;
          },
          addEventListener: (_: "release", fn: () => void) => void (onRelease = fn),
          fire: () => {
            lock.released = true;
            onRelease();
          },
        };
        locks.push(lock);
        return lock;
      },
    },
  };
}

describe("KDS screen lock", () => {
  it("asks for the lock, asks again when the tab is visible again, and releases on stop", async () => {
    const nav = fakeWakeLockNavigator();
    const doc = fakeDocument();
    const states: WakeLockState[] = [];
    const lock = createWakeLock(nav, doc, (s) => states.push(s));
    lock.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(states).toEqual(["active"]);
    // The browser drops the lock when the tab is hidden.
    doc.set(false);
    nav.locks[0].fire();
    expect(states.at(-1)).toBe("inactive");
    doc.set(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(nav.locks).toHaveLength(2);
    expect(states.at(-1)).toBe("active");
    lock.stop();
    expect(nav.locks[1].released).toBe(true);
    expect(doc.count()).toBe(0);
  });

  it("says so when the browser has no Wake Lock, and when it refuses", async () => {
    const none: WakeLockState[] = [];
    createWakeLock({}, fakeDocument(), (s) => none.push(s)).start();
    expect(none).toEqual(["unsupported"]);

    const refused: WakeLockState[] = [];
    createWakeLock({ wakeLock: { request: async () => Promise.reject(new Error("denied")) } }, fakeDocument(), (s) => refused.push(s)).start();
    await vi.advanceTimersByTimeAsync(0);
    expect(refused).toEqual(["inactive"]);
  });

  it("releases a lock that arrives after stop", async () => {
    const nav = fakeWakeLockNavigator();
    const lock = createWakeLock(nav, fakeDocument(), () => undefined);
    lock.start();
    lock.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(nav.locks[0].released).toBe(true);
  });
});

function fakeAudio(state: string) {
  let nodes = 0;
  const node = () => ({
    type: "",
    frequency: { value: 0 },
    gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined },
    onended: null as (() => void) | null,
    connect: () => undefined,
    start: () => void (nodes += 1),
    stop: () => undefined,
    disconnect: () => void (nodes -= 1),
  });
  const ctx = {
    state,
    currentTime: 0,
    destination: {},
    resume: async () => {
      ctx.state = "running";
    },
    close: vi.fn(async () => undefined),
    createOscillator: node,
    createGain: node,
  } as unknown as AudioContextLike;
  return { ctx, open: () => nodes };
}

describe("KDS sound", () => {
  it("is silent until a tap unlocks it, then plays and frees its nodes", async () => {
    const audio = fakeAudio("suspended");
    const chime = createChime(() => audio.ctx);
    chime.play();
    expect(audio.open()).toBe(0);
    expect(await chime.unlock()).toBe(true);
    chime.play();
    expect(audio.open()).toBe(2);
    chime.close();
    expect(audio.ctx.close).toHaveBeenCalled();
  });

  it("reports that sound stays off when the browser has no audio", async () => {
    expect(await createChime(null).unlock()).toBe(false);
  });
});
