import { describe, expect, it } from "vitest";
import { coalesce } from "@/lib/counter/coalesce";
import { CounterLive, LIVE_RECONNECT_MS, LIVE_UNAUTHORIZED_RETRY_MS, liveUrl, type LiveState } from "@/lib/counter/live";
import { LIVE_CLOSE_UNAUTHORIZED, type LiveTopic } from "@/lib/counter/live-protocol";
import { counterLivePort } from "@/lib/counter/live-port";

/*
 * The Counter app's live socket client (ADR-027) against a scripted socket and a manual clock: sign-in,
 * events, reconnecting with backoff, a dead connection noticed by the heartbeat, and refused tokens.
 * The real server is covered by counter-realtime.test.ts.
 */

class Clock {
  now = 0;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private nextId = 1;
  set = (fn: () => void, ms: number) => {
    const id = this.nextId++;
    this.timers.push({ at: this.now + ms, fn, id });
    return id;
  };
  clear = (id: unknown) => {
    this.timers = this.timers.filter((t) => t.id !== id);
  };
  advance(ms: number) {
    const end = this.now + ms;
    for (;;) {
      const next = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.timers = this.timers.filter((t) => t !== next);
      this.now = next.at;
      next.fn();
    }
    this.now = end;
  }
}

class FakeSocket {
  static instances: FakeSocket[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  // Server side of the script.
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

function setup(tokens: { deviceToken: string; sessionToken: string } | null = { deviceToken: "dev", sessionToken: "ses" }) {
  FakeSocket.instances = [];
  const clock = new Clock();
  const events: LiveTopic[] = [];
  const states: LiveState[] = [];
  const live = new CounterLive({
    url: "wss://counter.test/api/counter/v1/live",
    tokens: () => tokens,
    onEvent: (topic) => events.push(topic),
    onState: (state) => states.push(state),
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    setTimer: clock.set,
    clearTimer: clock.clear,
    now: () => clock.now,
    random: () => 0,
  });
  const socket = () => FakeSocket.instances.at(-1)!;
  return { clock, events, states, live, socket };
}

describe("CounterLive", () => {
  it("signs in with the device and session tokens, then passes on the store's events", () => {
    const { live, socket, events, states } = setup();
    live.start();
    expect(states).toEqual(["connecting"]);
    socket().open();
    expect(socket().sent).toEqual([{ type: "auth", deviceToken: "dev", sessionToken: "ses" }]);
    socket().receive({ type: "ready", heartbeatMs: 20_000 });
    expect(states).toEqual(["connecting", "live"]);
    // Anything that changed before the socket was up is read at once.
    expect(events).toEqual(["resync"]);
    socket().receive({ type: "event", topic: "print" });
    socket().receive({ type: "event", topic: "orders" });
    socket().receive({ type: "event", topic: "not-a-topic" });
    socket().receive("garbage");
    expect(events).toEqual(["resync", "print", "orders"]);
  });

  it("reconnects after 1, 2, 5, 10 and then every 20 seconds, and resets once it is live again", () => {
    const { live, socket, clock, states } = setup();
    live.start();
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      const before = FakeSocket.instances.length;
      socket().drop();
      const start = clock.now;
      while (FakeSocket.instances.length === before) clock.advance(100);
      waits.push(clock.now - start);
    }
    expect(waits).toEqual([...LIVE_RECONNECT_MS, 20_000]);
    socket().open();
    socket().receive({ type: "ready", heartbeatMs: 20_000 });
    expect(states.at(-1)).toBe("live");
    socket().drop();
    clock.advance(LIVE_RECONNECT_MS[0]);
    expect(states.at(-1)).toBe("connecting");
  });

  it("reconnects at once when the network comes back", () => {
    const { live, socket, clock } = setup();
    live.start();
    socket().drop();
    socket().drop();
    clock.advance(LIVE_RECONNECT_MS[0]);
    socket().drop();
    const count = FakeSocket.instances.length;
    live.reconnectNow();
    expect(FakeSocket.instances.length).toBe(count + 1);
  });

  it("pings on the server's interval and drops a connection that went silent", () => {
    const { live, socket, clock, states } = setup();
    live.start();
    const first = socket();
    first.open();
    first.receive({ type: "ready", heartbeatMs: 10_000 });
    clock.advance(10_000);
    expect(first.sent.at(-1)).toEqual({ type: "ping" });
    first.receive({ type: "pong" });
    clock.advance(10_000);
    expect(states.at(-1)).toBe("live");
    // No pong for two intervals: the Wi-Fi went away without the socket closing.
    clock.advance(20_000);
    expect(states.at(-1)).toBe("down");
    expect(first.readyState).toBe(3);
    clock.advance(LIVE_RECONNECT_MS[0]);
    expect(socket()).not.toBe(first);
  });

  it("waits longer after the server refused the tokens, and does not connect without them", () => {
    const { live, socket, clock } = setup();
    live.start();
    socket().open();
    socket().drop(LIVE_CLOSE_UNAUTHORIZED);
    const count = FakeSocket.instances.length;
    clock.advance(LIVE_UNAUTHORIZED_RETRY_MS - 1);
    expect(FakeSocket.instances.length).toBe(count);
    clock.advance(10_000);
    expect(FakeSocket.instances.length).toBe(count + 1);

    const signedOut = setup(null);
    signedOut.live.start();
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("stops for good", () => {
    const { live, socket, clock, states } = setup();
    live.start();
    socket().open();
    live.stop();
    expect(states.at(-1)).toBe("down");
    clock.advance(120_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("builds the socket URL on the page's origin", () => {
    expect(liveUrl({ protocol: "https:", host: "nostro.servana.id" })).toBe("wss://nostro.servana.id/api/counter/v1/live");
    expect(liveUrl({ protocol: "http:", host: "localhost:3000" })).toBe("ws://localhost:3000/api/counter/v1/live");
  });

  it("reads the live server port from COUNTER_LIVE_PORT", () => {
    expect(counterLivePort({})).toBe(3901);
    expect(counterLivePort({ COUNTER_LIVE_PORT: "4100" })).toBe(4100);
    expect(counterLivePort({ COUNTER_LIVE_PORT: "nope" })).toBe(3901);
    expect(counterLivePort({ COUNTER_LIVE_PORT: "70000" })).toBe(3901);
  });
});

describe("coalesce", () => {
  it("never runs the task twice at once and runs it once more for every burst of calls during a run", async () => {
    let running = 0;
    let most = 0;
    let runs = 0;
    const releases: (() => void)[] = [];
    const sync = coalesce(async () => {
      runs++;
      running++;
      most = Math.max(most, running);
      await new Promise<void>((resolve) => releases.push(resolve));
      running--;
    });
    const first = sync();
    const second = sync();
    const third = sync();
    expect(second).toBe(third);
    expect(runs).toBe(1);
    releases.shift()!();
    await first;
    await Promise.resolve();
    await Promise.resolve();
    expect(runs).toBe(2);
    releases.shift()!();
    await second;
    expect(most).toBe(1);
    expect(runs).toBe(2);
  });

  it("passes a failure to the callers of that run and keeps working", async () => {
    let fail = true;
    const sync = coalesce(async () => {
      if (fail) throw new Error("offline");
    });
    await expect(sync()).rejects.toThrow("offline");
    fail = false;
    await expect(sync()).resolves.toBeUndefined();
  });
});
