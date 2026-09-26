import { COUNTER_LIVE_PATH, isLiveTopic, LIVE_CLOSE_UNAUTHORIZED, type LiveServerMessage, type LiveTopic } from "./live-protocol";

/*
 * The Counter app's end of the live socket (ADR-027). It keeps one WebSocket open while a cashier is
 * signed in and calls `onEvent` when the store changes. When the socket is down the app polls the API
 * faster (CounterProvider), so the socket only makes things quicker and never decides what prints.
 */

export type LiveState = "connecting" | "live" | "down";

type Timer = unknown;

export interface CounterLiveOptions {
  /** ws:// or wss:// URL of the live socket. */
  url: string;
  tokens: () => { deviceToken: string; sessionToken: string } | null;
  onEvent: (topic: LiveTopic) => void;
  onState: (state: LiveState) => void;
  WebSocketImpl?: typeof WebSocket;
  setTimer?: (fn: () => void, ms: number) => Timer;
  clearTimer?: (timer: Timer) => void;
  now?: () => number;
  random?: () => number;
}

/** Waits before reconnecting: 1 s, 2 s, 5 s, 10 s, then every 20 s, each with up to 20% jitter. */
export const LIVE_RECONNECT_MS = [1_000, 2_000, 5_000, 10_000, 20_000] as const;
/** After the server refused the tokens: the API sign-in check runs in the meantime. */
export const LIVE_UNAUTHORIZED_RETRY_MS = 30_000;
/** Ping interval until the server says its own. */
const DEFAULT_HEARTBEAT_MS = 20_000;

/** The live socket URL on the page's own origin. */
export function liveUrl(location: Pick<Location, "protocol" | "host">): string {
  return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${COUNTER_LIVE_PATH}`;
}

export class CounterLive {
  private socket: WebSocket | null = null;
  private state: LiveState = "down";
  private attempt = 0;
  private reconnectTimer: Timer | null = null;
  private heartbeatTimer: Timer | null = null;
  private lastMessage = 0;
  private heartbeatMs = DEFAULT_HEARTBEAT_MS;
  private stopped = true;
  private readonly setTimer: (fn: () => void, ms: number) => Timer;
  private readonly clearTimer: (timer: Timer) => void;
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(private readonly opts: CounterLiveOptions) {
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
  }

  get current(): LiveState {
    return this.state;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.clearReconnect();
    this.teardown();
    this.setState("down");
  }

  /** The network came back: try now instead of waiting out the backoff. */
  reconnectNow() {
    if (this.stopped || this.state !== "down") return;
    this.clearReconnect();
    this.attempt = 0;
    this.connect();
  }

  private connect() {
    const tokens = this.opts.tokens();
    if (!tokens) return this.scheduleReconnect(LIVE_UNAUTHORIZED_RETRY_MS);
    const Impl = this.opts.WebSocketImpl ?? WebSocket;
    this.setState("connecting");
    let socket: WebSocket;
    try {
      socket = new Impl(this.opts.url);
    } catch {
      return this.scheduleReconnect();
    }
    this.socket = socket;
    socket.onopen = () => {
      this.lastMessage = this.now();
      socket.send(JSON.stringify({ type: "auth", ...tokens }));
    };
    socket.onmessage = (event: MessageEvent) => {
      this.lastMessage = this.now();
      let message: LiveServerMessage;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.type === "ready") {
        this.attempt = 0;
        this.heartbeatMs = message.heartbeatMs > 0 ? message.heartbeatMs : DEFAULT_HEARTBEAT_MS;
        this.startHeartbeat();
        this.setState("live");
        // Whatever changed while the socket was down was not heard: read it now.
        this.opts.onEvent("resync");
      } else if (message.type === "event" && isLiveTopic(message.topic)) {
        this.opts.onEvent(message.topic);
      }
    };
    socket.onclose = (event: CloseEvent) => this.closed(socket, event.code);
    socket.onerror = () => {
      // onclose follows and reconnects.
    };
  }

  private closed(socket: WebSocket, code: number) {
    if (this.socket !== socket) return;
    this.teardown();
    this.setState("down");
    if (!this.stopped) this.scheduleReconnect(code === LIVE_CLOSE_UNAUTHORIZED ? LIVE_UNAUTHORIZED_RETRY_MS : undefined);
  }

  private startHeartbeat() {
    this.clearHeartbeat();
    const beat = () => {
      const socket = this.socket;
      if (!socket) return;
      // Nothing heard for two intervals (not even the pong): the connection is dead without having closed.
      if (this.now() - this.lastMessage > this.heartbeatMs * 2) {
        this.closed(socket, 4000);
        return;
      }
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ type: "ping" }));
      this.heartbeatTimer = this.setTimer(beat, this.heartbeatMs);
    };
    this.heartbeatTimer = this.setTimer(beat, this.heartbeatMs);
  }

  private scheduleReconnect(fixedMs?: number) {
    if (this.stopped) return;
    this.clearReconnect();
    const base = fixedMs ?? LIVE_RECONNECT_MS[Math.min(this.attempt, LIVE_RECONNECT_MS.length - 1)];
    this.attempt++;
    const delay = Math.round(base * (1 + this.random() * 0.2));
    this.reconnectTimer = this.setTimer(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private teardown() {
    this.clearHeartbeat();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      if (socket.readyState === socket.CONNECTING || socket.readyState === socket.OPEN) socket.close();
    }
  }

  private clearReconnect() {
    if (this.reconnectTimer !== null) this.clearTimer(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private clearHeartbeat() {
    if (this.heartbeatTimer !== null) this.clearTimer(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private setState(state: LiveState) {
    if (this.state === state) return;
    this.state = state;
    this.opts.onState(state);
  }
}
