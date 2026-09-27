import type { Kysely } from "kysely";
import { Client, type Notification } from "pg";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import {
  isLiveTopic,
  LIVE_CLOSE_GOING_AWAY,
  LIVE_CLOSE_UNAUTHORIZED,
  type LiveServerMessage,
  type LiveTopic,
} from "@/lib/counter/live-protocol";
import type { DB } from "@/server/db/types";
import { authenticateDevice, resolveSession } from "./auth";

/*
 * The Counter live server (ADR-027). Counter devices keep a WebSocket open; when the database says a
 * store's print jobs, orders or tables changed (NOTIFY counter_events, migration 0017), every device
 * at that store hears it at once and reads the change through the Counter API.
 *
 * It runs inside the Next.js server process on a port of its own (src/instrumentation.ts), and Next
 * proxies /api/counter/v1/live to it (next.config.ts), so it needs no separate deployment. The socket
 * carries no order data and changes nothing: tokens arrive in the first message, not in a cookie, so a
 * page on another site gains nothing by opening one.
 */

export const LIVE_CHANNEL = "counter_events";
/** The LISTEN connection's name in pg_stat_activity. */
export const LIVE_APPLICATION_NAME = "servana-counter-live";
/** How long a new socket has to send its tokens. */
export const LIVE_AUTH_TIMEOUT_MS = 5_000;
/** The app pings this often; the server drops a socket that stays silent for two intervals. */
export const LIVE_HEARTBEAT_MS = 20_000;
/** Signed-out cashiers and disabled devices lose their socket within this time. */
export const LIVE_RECHECK_MS = 60_000;
const DB_RECONNECT_MS = [1_000, 2_000, 5_000, 10_000] as const;
const MAX_MESSAGE_BYTES = 4 * 1024;
/**
 * Every signed-in device holds one socket. These caps stop a flood of connections from exhausting
 * memory; sockets that have not signed in yet get the smaller share. Refused ones retry later.
 */
export const LIVE_MAX_SOCKETS = 5_000;
export const LIVE_MAX_PENDING = 500;
/** WebSocket close code 1013: try again later. */
const CLOSE_TRY_AGAIN_LATER = 1013;

export interface LiveServerOptions {
  db: Kysely<DB>;
  /** A dedicated connection for LISTEN; pooled connections cannot hold one. */
  connectionString: string;
  host?: string;
  /** 0 picks a free port (tests). */
  port: number;
  now?: () => Date;
  log?: Pick<Console, "info" | "warn">;
}

export interface LiveServer {
  port: number;
  /** Sockets signed in, by store. */
  clients(storeId?: string): number;
  close(): Promise<void>;
}

interface LiveClient {
  socket: WebSocket;
  storeId: string | null;
  deviceToken: string;
  sessionToken: string;
  lastSeen: number;
}

export async function startLiveServer(opts: LiveServerOptions): Promise<LiveServer> {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? console;
  const byStore = new Map<string, Set<LiveClient>>();
  const all = new Set<LiveClient>();
  let closing = false;

  const send = (client: LiveClient, message: LiveServerMessage) => {
    if (client.socket.readyState === client.socket.OPEN) client.socket.send(JSON.stringify(message));
  };

  const broadcast = (storeId: string | null, topic: LiveTopic) => {
    const targets = storeId ? byStore.get(storeId) : all;
    for (const client of targets ?? []) if (client.storeId) send(client, { type: "event", topic });
  };

  const forget = (client: LiveClient) => {
    all.delete(client);
    if (client.storeId) {
      const set = byStore.get(client.storeId);
      set?.delete(client);
      if (set && !set.size) byStore.delete(client.storeId);
    }
  };

  /** Checks both tokens; returns the store or null when either is no longer valid. */
  const authorize = async (deviceToken: string, sessionToken: string): Promise<string | null> => {
    try {
      const device = await authenticateDevice(opts.db, deviceToken, now());
      await resolveSession(opts.db, device, sessionToken, now());
      return device.storeId;
    } catch {
      return null;
    }
  };

  // ------------------------------------------------------------------ Database notifications

  let listener: Client | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;

  const onNotification = (message: Notification) => {
    if (message.channel !== LIVE_CHANNEL || !message.payload) return;
    let payload: unknown;
    try {
      payload = JSON.parse(message.payload);
    } catch {
      return;
    }
    const { storeId, topic } = (payload ?? {}) as { storeId?: unknown; topic?: unknown };
    if (typeof storeId === "string" && isLiveTopic(topic)) broadcast(storeId, topic);
  };

  const listen = async (): Promise<void> => {
    const client = new Client({ connectionString: opts.connectionString, application_name: LIVE_APPLICATION_NAME });
    client.on("notification", onNotification);
    client.on("error", (error) => {
      log.warn("counter live: database listener failed", { error: error.message });
      void client.end().catch(() => undefined);
    });
    client.on("end", () => {
      if (listener !== client) return;
      listener = null;
      scheduleReconnect();
    });
    await client.connect();
    await client.query(`LISTEN ${LIVE_CHANNEL}`);
    listener = client;
  };

  const scheduleReconnect = () => {
    if (closing || reconnectTimer) return;
    const delay = DB_RECONNECT_MS[Math.min(reconnectAttempt, DB_RECONNECT_MS.length - 1)];
    reconnectAttempt++;
    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null;
      try {
        await listen();
        reconnectAttempt = 0;
        // Anything that changed while the listener was down was not heard: every device reads it all.
        broadcast(null, "resync");
      } catch (error) {
        log.warn("counter live: database listener reconnect failed", { error: error instanceof Error ? error.message : String(error) });
        scheduleReconnect();
      }
    }, delay);
  };

  await listen();

  // ------------------------------------------------------------------ Sockets

  const wss = new WebSocketServer({ host: opts.host ?? "127.0.0.1", port: opts.port, path: "/live", maxPayload: MAX_MESSAGE_BYTES });
  await new Promise<void>((resolve, reject) => {
    wss.once("listening", resolve);
    wss.once("error", reject);
  });
  wss.on("error", (error) => log.warn("counter live: server error", { error: error.message }));

  wss.on("connection", (socket: WebSocket) => {
    let pending = 0;
    for (const other of all) if (!other.storeId) pending++;
    if (all.size >= LIVE_MAX_SOCKETS || pending >= LIVE_MAX_PENDING) {
      socket.close(CLOSE_TRY_AGAIN_LATER, "busy");
      return;
    }
    const client: LiveClient = { socket, storeId: null, deviceToken: "", sessionToken: "", lastSeen: Date.now() };
    all.add(client);
    const authTimer = setTimeout(() => {
      if (!client.storeId) socket.close(LIVE_CLOSE_UNAUTHORIZED, "auth timeout");
    }, LIVE_AUTH_TIMEOUT_MS);
    let authorizing = false;

    socket.on("message", async (data: RawData) => {
      client.lastSeen = Date.now();
      let message: { type?: unknown; deviceToken?: unknown; sessionToken?: unknown };
      try {
        message = JSON.parse(data.toString());
      } catch {
        send(client, { type: "error", code: "invalid_input", message: "Pesan bukan JSON." });
        return;
      }
      if (message?.type === "ping") {
        send(client, { type: "pong" });
        return;
      }
      if (message?.type !== "auth" || client.storeId || authorizing) return;
      if (typeof message.deviceToken !== "string" || typeof message.sessionToken !== "string") {
        socket.close(LIVE_CLOSE_UNAUTHORIZED, "tokens missing");
        return;
      }
      authorizing = true;
      const storeId = await authorize(message.deviceToken, message.sessionToken);
      authorizing = false;
      if (!storeId) {
        send(client, { type: "error", code: "unauthorized", message: "Sesi kasir berakhir. Masuk lagi." });
        socket.close(LIVE_CLOSE_UNAUTHORIZED, "unauthorized");
        return;
      }
      if (socket.readyState !== socket.OPEN) return;
      clearTimeout(authTimer);
      client.storeId = storeId;
      client.deviceToken = message.deviceToken;
      client.sessionToken = message.sessionToken;
      const set = byStore.get(storeId) ?? new Set<LiveClient>();
      set.add(client);
      byStore.set(storeId, set);
      send(client, { type: "ready", heartbeatMs: LIVE_HEARTBEAT_MS });
    });
    socket.on("pong", () => {
      client.lastSeen = Date.now();
    });
    socket.on("close", () => {
      clearTimeout(authTimer);
      forget(client);
    });
    socket.on("error", () => socket.terminate());
  });

  // A socket that went quiet (the tablet slept or lost Wi-Fi without closing) is dropped; the app reconnects.
  const heartbeat = setInterval(() => {
    const cutoff = Date.now() - LIVE_HEARTBEAT_MS * 2;
    for (const client of all) {
      if (client.lastSeen < cutoff) client.socket.terminate();
      else if (client.socket.readyState === client.socket.OPEN) client.socket.ping();
    }
  }, LIVE_HEARTBEAT_MS);

  // Sessions end (sign-out, expiry, a disabled device) without the socket noticing; check them again.
  let rechecking = false;
  const recheck = setInterval(async () => {
    if (rechecking) return;
    rechecking = true;
    try {
      for (const client of [...all]) {
        if (!client.storeId) continue;
        const storeId = await authorize(client.deviceToken, client.sessionToken);
        if (storeId !== client.storeId) client.socket.close(LIVE_CLOSE_UNAUTHORIZED, "session ended");
      }
    } finally {
      rechecking = false;
    }
  }, LIVE_RECHECK_MS);

  const address = wss.address();
  const port = typeof address === "object" && address ? address.port : opts.port;
  log.info(`counter live: listening on ${opts.host ?? "127.0.0.1"}:${port}`);

  return {
    port,
    clients(storeId) {
      if (storeId) return byStore.get(storeId)?.size ?? 0;
      let count = 0;
      for (const client of all) if (client.storeId) count++;
      return count;
    },
    async close() {
      closing = true;
      clearInterval(heartbeat);
      clearInterval(recheck);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      for (const client of all) client.socket.close(LIVE_CLOSE_GOING_AWAY, "server closing");
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      const current = listener;
      listener = null;
      await current?.end().catch(() => undefined);
    },
  };
}
