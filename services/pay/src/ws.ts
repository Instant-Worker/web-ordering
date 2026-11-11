import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { assertMerchant, verifyTicket, type TokenKeys } from "./auth.ts";
import type { Deps } from "./deps.ts";
import { ApiError } from "./errors.ts";
import { eventView } from "./payments.ts";
import { fetchBatch } from "./stream.ts";
import type { StreamGuard } from "./stream-guard.ts";

/** Close codes (PRD 11.2). */
export const CLOSE = { badHello: 4400, unauthorized: 4401, forbidden: 4403, heartbeat: 4408, slowClient: 4413, tooMany: 4429, server: 4500 } as const;

export interface WsOptions {
  pollMs: number;
  heartbeatMs: number;
  /** Bytes queued for a client before it is cut off as too slow. */
  maxBuffered: number;
  /** How long a client has to send its hello. */
  helloMs: number;
}

const uuid = z.string().uuid();
const eventType = z.string().regex(/^[a-z_]+(\.([a-z_]+|\*))?$/);
const hello = z.object({
  op: z.literal("hello"),
  ticket: z.string().min(1),
  resume_from: z.number().int().min(0).optional(),
  filter: z.object({ merchant_ids: z.array(uuid).length(1), store_ids: z.array(uuid).max(50).default([]), types: z.array(eventType).max(20).default([]), payment_ids: z.array(uuid).max(50).default([]) }),
});

/**
 * WebSocket on `/v1/stream` (PRD 11.2): the client sends `hello` with a one-use ticket and a filter for one merchant, the server
 * answers `ready`, replays after `resume_from` (else follows from now), then sends `event` frames. Same log and filter as SSE.
 * Not built: named consumers and server-side `ack` cursors (they need a table); `ack` frames are ignored.
 */
export function attachWebSocket(server: Server, deps: Deps, keys: TokenKeys, guard: StreamGuard, options: Partial<WsOptions> = {}): WebSocketServer {
  const o: WsOptions = { pollMs: 1_000, heartbeatMs: 25_000, maxBuffered: 1_000_000, helloMs: 10_000, ...options };
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    if (new URL(req.url ?? "/", "http://x").pathname !== "/v1/stream") return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => void serve(ws));
  });

  async function serve(ws: WebSocket): Promise<void> {
    let release: (() => void) | undefined;
    let alive = true;
    let missed = 0;
    const close = (code: number, reason: string) => {
      alive = false;
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(code, reason);
    };
    const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    ws.on("close", () => {
      alive = false;
      release?.();
    });
    ws.on("error", () => close(CLOSE.server, "error"));
    ws.on("pong", () => (missed = 0));
    const beat = setInterval(() => {
      if (++missed > 2) return close(CLOSE.heartbeat, "no pong");
      ws.ping();
    }, o.heartbeatMs);
    ws.on("close", () => clearInterval(beat));

    try {
      const first = await new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), o.helloMs);
        ws.once("message", (data) => {
          clearTimeout(timer);
          resolve(data.toString());
        });
        ws.once("close", () => resolve(null));
      });
      if (first === null) return close(CLOSE.badHello, "hello expected");
      let parsed: z.output<typeof hello>;
      try {
        parsed = hello.parse(JSON.parse(first));
      } catch {
        return close(CLOSE.badHello, "bad hello");
      }
      let claims;
      try {
        claims = verifyTicket(keys, parsed.ticket, deps.now());
        guard.redeem(claims, deps.now());
      } catch {
        return close(CLOSE.unauthorized, "bad ticket");
      }
      const merchantId = parsed.filter.merchant_ids[0]!;
      try {
        assertMerchant(claims, merchantId);
      } catch {
        return close(CLOSE.forbidden, "merchant not granted");
      }
      try {
        release = guard.acquire(claims.sub);
      } catch (e) {
        return close(e instanceof ApiError ? CLOSE.tooMany : CLOSE.server, "too many streams");
      }
      if (!alive) return release();

      const q = { merchantId, after: 0, types: parsed.filter.types, paymentIds: parsed.filter.payment_ids, storeIds: parsed.filter.store_ids };
      const head = (await deps.db.selectFrom("merchant_event_cursors").select("last_seq").where("merchant_id", "=", merchantId).executeTakeFirst())?.last_seq ?? 0;
      let cursor = parsed.resume_from ?? head;
      const send = (frame: unknown) => ws.send(JSON.stringify(frame));
      send({ op: "ready", session_id: randomUUID(), heartbeat_ms: o.heartbeatMs, head_seq: head });
      const oldest = (await deps.db.selectFrom("events").select("seq").where("merchant_id", "=", merchantId).orderBy("seq").limit(1).executeTakeFirst())?.seq;
      if (oldest !== undefined && cursor + 1 < oldest) {
        send({ op: "resync_required", oldest_seq: oldest });
        cursor = head;
      }

      while (alive) {
        const { rows, hits } = await fetchBatch(deps, q, cursor);
        if (rows.length === 0) {
          await wait(o.pollMs);
          continue;
        }
        cursor = rows[rows.length - 1]!.seq;
        for (const e of hits) send({ op: "event", event: eventView(e) });
        if (ws.bufferedAmount > o.maxBuffered) return close(CLOSE.slowClient, "too slow");
        if (rows.length < 100) await wait(o.pollMs);
      }
    } catch (e) {
      console.error("ws", e instanceof Error ? e.message : "unknown");
      close(CLOSE.server, "server error");
    }
  }
  return wss;
}
