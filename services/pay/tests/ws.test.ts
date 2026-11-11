import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/app.ts";
import { loadKeys } from "../src/auth.ts";
import { appendEvent } from "../src/events.ts";
import { createStreamGuard } from "../src/stream-guard.ts";
import { attachWebSocket } from "../src/ws.ts";
import { MERCHANT, OTHER_MERCHANT, makeWorld, paymentBody, type World } from "./helpers.ts";
import { getRequestListener } from "@hono/node-server";
import type { WsOptions } from "../src/ws.ts";

let w: World;
let server: Server;
let base = "";
let P1 = "";
const guard = createStreamGuard(2);
beforeAll(async () => {
  w = await makeWorld("ws");
  const keys = loadKeys();
  const app = createApp(w.deps, keys, {}, { pollMs: 20, keepaliveMs: 120, guard });
  server = createServer(getRequestListener(app.fetch));
  attachWebSocket(server, w.deps, keys, guard, { pollMs: 20, heartbeatMs: 10_000, helloMs: 300 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  P1 = (await w.call("POST", "/v1/payments", { body: paymentBody(), key: "k1" })).body.payment_id;
  tokenFor = async () => {
    const res = await app.request("/v1/auth/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: "00000000-0000-7000-8000-0000000000c1", client_secret: "test-secret" }) });
    const bearer = ((await res.json()) as { access_token: string }).access_token;
    const t = await app.request("/v1/stream/tickets", { method: "POST", headers: { authorization: `Bearer ${bearer}` } });
    return ((await t.json()) as { ticket: string }).ticket;
  };
});
afterAll(async () => {
  server.close();
  await w.close();
});
let tokenFor: () => Promise<string>;

async function emit(type: "payment.created" | "payment.paid", paymentId: string | null = null) {
  await w.db.transaction().execute((trx) => appendEvent(trx, { merchantId: MERCHANT, paymentId, type, paymentVersion: 1, livemode: false, data: { n: 1 }, now: w.clock.now }));
}
const head = async () => (await w.db.selectFrom("merchant_event_cursors").select("last_seq").where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow()).last_seq;

/** Connects, sends `hello` (if given), and collects frames until `done` or the socket closes. */
function run(hello: unknown, done: (frames: any[]) => boolean = () => false) {
  return new Promise<{ frames: any[]; code: number; ws: WebSocket }>((resolve) => {
    const ws = new WebSocket(`ws://${base}/v1/stream`);
    const frames: any[] = [];
    const timer = setTimeout(() => ws.close(), 3_000);
    ws.on("open", () => hello !== undefined && ws.send(typeof hello === "string" ? hello : JSON.stringify(hello)));
    ws.on("message", (d) => {
      frames.push(JSON.parse(d.toString()));
      if (done(frames)) ws.close();
    });
    ws.on("close", (code) => {
      clearTimeout(timer);
      resolve({ frames, code, ws });
    });
  });
}
const helloFor = async (over: Record<string, unknown> = {}, filter: Record<string, unknown> = {}) => ({ op: "hello", ticket: await tokenFor(), filter: { merchant_ids: [MERCHANT], ...filter }, ...over });

describe("WebSocket /v1/stream", () => {
  it("answers ready, replays after resume_from in order, then follows", async () => {
    await emit("payment.created", P1);
    await emit("payment.paid", P1);
    const h = await head();
    const pending = run(await helloFor({ resume_from: h - 2 }), (f) => f.filter((x) => x.op === "event").length >= 3);
    setTimeout(() => void emit("payment.paid", P1), 80);
    const { frames } = await pending;
    expect(frames[0]).toMatchObject({ op: "ready", heartbeat_ms: 10_000, head_seq: h });
    expect(typeof frames[0].session_id).toBe("string");
    expect(frames.filter((f) => f.op === "event").map((f) => f.event.seq)).toEqual([h - 1, h, h + 1]);
  });

  it("with no resume_from follows from now, and applies the type filter", async () => {
    const h = await head();
    const pending = run(await helloFor({}, { types: ["payment.paid"] }), (f) => f.some((x) => x.op === "event"));
    setTimeout(() => void emit("payment.created", P1).then(() => emit("payment.paid", P1)), 80);
    const { frames } = await pending;
    expect(frames.filter((f) => f.op === "event").map((f) => f.event.seq)).toEqual([h + 2]);
  });

  it("closes 4400 on a bad or missing hello", async () => {
    expect((await run("not json")).code).toBe(4400);
    expect((await run({ op: "hello", ticket: "x", filter: { merchant_ids: [] } })).code).toBe(4400);
    expect((await run(undefined)).code).toBe(4400);
  });

  it("closes 4401 on a bad ticket and on a ticket used twice", async () => {
    expect((await run({ op: "hello", ticket: "nope", filter: { merchant_ids: [MERCHANT] } })).code).toBe(4401);
    const h = await helloFor();
    expect((await run(h, () => true)).code).not.toBe(4401);
    expect((await run(h)).code).toBe(4401);
  });

  it("closes 4403 for a merchant the client has no grant for", async () => {
    expect((await run(await helloFor({}, { merchant_ids: [OTHER_MERCHANT] }))).code).toBe(4403);
  });

  it("closes 4429 past the per-client limit", async () => {
    const a = run(await helloFor(), (f) => f.length > 0 && false);
    const b = run(await helloFor(), (f) => f.length > 0 && false);
    await new Promise((r) => setTimeout(r, 150));
    expect((await run(await helloFor())).code).toBe(4429);
    await Promise.all([a, b]);
  });

  /** A second server with its own options; `connect` opens one socket to it. */
  async function withServer(options: Partial<WsOptions>, test: (url: string) => Promise<void>) {
    const keys = loadKeys();
    const app2 = createApp(w.deps, keys, {}, { pollMs: 20, keepaliveMs: 120 });
    const srv = createServer(getRequestListener(app2.fetch));
    attachWebSocket(srv, w.deps, keys, createStreamGuard(), { pollMs: 20, helloMs: 300, ...options });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const ticket = async () => {
      const res = await app2.request("/v1/auth/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: "00000000-0000-7000-8000-0000000000c1", client_secret: "test-secret" }) });
      const t = await app2.request("/v1/stream/tickets", { method: "POST", headers: { authorization: `Bearer ${((await res.json()) as { access_token: string }).access_token}` } });
      return ((await t.json()) as { ticket: string }).ticket;
    };
    try {
      await test(`ws://127.0.0.1:${(srv.address() as AddressInfo).port}/v1/stream|${await ticket()}`);
    } finally {
      srv.close();
      srv.closeAllConnections();
    }
  }
  const closeCode = (url: string, hello: (ticket: string) => unknown, opts: { autoPong?: boolean; holdMs?: number } = {}) =>
    new Promise<{ code: number; frames: any[] }>((resolve) => {
      const [u, ticket] = url.split("|") as [string, string];
      const ws = new WebSocket(u, opts.autoPong === false ? { autoPong: false } : {});
      if (opts.holdMs) setTimeout(() => ws.close(1000), opts.holdMs);
      const frames: any[] = [];
      const timer = setTimeout(() => ws.terminate(), 3_000);
      ws.on("open", () => ws.send(JSON.stringify(hello(ticket))));
      ws.on("message", (d) => frames.push(JSON.parse(d.toString())));
      ws.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code, frames });
      });
    });
  const hi = (extra: Record<string, unknown> = {}) => (ticket: string) => ({ op: "hello", ticket, filter: { merchant_ids: [MERCHANT] }, ...extra });

  it("closes 4408 when the client stops answering pings", async () => {
    await withServer({ heartbeatMs: 40 }, async (url) => {
      const started = Date.now();
      const { code } = await closeCode(url, hi(), { autoPong: false });
      expect(code).toBe(4408);
      expect(Date.now() - started).toBeLessThan(1_000);
    });
  });

  it("keeps a client that answers pings", async () => {
    await withServer({ heartbeatMs: 40 }, async (url) => {
      const { code } = await closeCode(url, hi(), { holdMs: 300 });
      expect(code).toBe(1000);
    });
  });

  it("closes 4413 when a client falls behind the send buffer", async () => {
    await emit("payment.created", P1);
    await withServer({ maxBuffered: -1 }, async (url) => {
      const h = await head();
      const { code, frames } = await closeCode(url, hi({ resume_from: h - 1 }));
      expect(code).toBe(4413);
      expect(frames.some((f) => f.op === "event")).toBe(true);
    });
  });
});
