import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadKeys } from "../src/auth.ts";
import { appendEvent } from "../src/events.ts";
import { MERCHANT, OTHER_MERCHANT, makeWorld, paymentBody, type World } from "./helpers.ts";

const FAST = { pollMs: 20, keepaliveMs: 120 };
let w: World;
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  w = await makeWorld("stream");
  app = createApp(w.deps, loadKeys(), {}, FAST);
  P1 = (await w.call("POST", "/v1/payments", { body: paymentBody(), key: "k1" })).body.payment_id;
  P2 = (await w.call("POST", "/v1/payments", { body: paymentBody(), key: "k2" })).body.payment_id;
});
afterAll(() => w.close());

let P1 = "";
let P2 = "";

async function emit(merchantId: string, type: "payment.created" | "payment.paid" | "refund.created", paymentId: string | null = null) {
  await w.db.transaction().execute((trx) => appendEvent(trx, { merchantId, paymentId, type, paymentVersion: 1, livemode: false, data: { n: 1 }, now: w.clock.now }));
}

async function token(as: "main" | "other" = "main") {
  const id = as === "main" ? "00000000-0000-7000-8000-0000000000c1" : "00000000-0000-7000-8000-0000000000c2";
  const res = await app.request("/v1/auth/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: id, client_secret: "test-secret" }) });
  return ((await res.json()) as { access_token: string }).access_token;
}

/** Opens the stream and reads until `done(text)` is true, then aborts it. */
async function read(query: string, done: (text: string) => boolean, headers: Record<string, string> = {}, as: "main" | "other" = "main") {
  const ac = new AbortController();
  const res = await app.request(`/v1/stream?${query}`, { headers: { authorization: `Bearer ${await token(as)}`, ...headers }, signal: ac.signal });
  if (res.status !== 200) return { res, text: await res.text() };
  const reader = res.body!.getReader();
  let text = "";
  const timeout = setTimeout(() => ac.abort(), 3_000);
  try {
    while (!done(text)) {
      const { value, done: finished } = await reader.read();
      if (finished) break;
      text += new TextDecoder().decode(value);
    }
  } finally {
    clearTimeout(timeout);
    ac.abort();
    await reader.cancel().catch(() => undefined);
  }
  return { res, text };
}

const ids = (text: string) => [...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));

describe("GET /v1/stream", () => {
  it("replays from Last-Event-ID in order, then follows new events", async () => {
    await emit(MERCHANT, "payment.created", P1);
    await emit(MERCHANT, "payment.paid", P1);
    const head = (await w.db.selectFrom("merchant_event_cursors").select("last_seq").where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow()).last_seq;
    const pending = read(`merchant_id=${MERCHANT}`, (t) => ids(t).length >= 3, { "last-event-id": String(head - 2) });
    const late = new Promise<void>((r) => setTimeout(() => void emit(MERCHANT, "refund.created", P1).then(r), 60));
    const { res, text } = await pending;
    await late;
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(ids(text)).toEqual([head - 1, head, head + 1]);
    expect(text).toContain("event: payment.created\n");
    expect(text).toContain(`data: {"event_id":`);
  });

  it("with no cursor follows from now and does not replay history", async () => {
    const head = (await w.db.selectFrom("merchant_event_cursors").select("last_seq").where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow()).last_seq;
    const pending = read(`merchant_id=${MERCHANT}`, (t) => ids(t).length >= 1);
    const late = new Promise<void>((r) => setTimeout(() => void emit(MERCHANT, "payment.paid", P2).then(r), 60));
    const { text } = await pending;
    await late;
    expect(ids(text)).toEqual([head + 1]);
  });

  it("filters by type pattern and payment id, and still moves past the dropped events", async () => {
    const base = (await w.db.selectFrom("merchant_event_cursors").select("last_seq").where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow()).last_seq;
    await emit(MERCHANT, "payment.created", P1);
    await emit(MERCHANT, "refund.created", P2);
    await emit(MERCHANT, "payment.paid", P2);
    const { text } = await read(`merchant_id=${MERCHANT}&after=${base}&types=payment.*&payment_ids=${P2}`, (t) => ids(t).length >= 1);

    expect(ids(text)).toEqual([base + 3]);
    expect(text).not.toContain("refund.created");
  });

  it("sends a keepalive comment when idle", async () => {
    const { text } = await read(`merchant_id=${MERCHANT}`, (t) => t.includes(":keepalive"));
    expect(text).toContain(":keepalive\n\n");
  });

  it("never sends another merchant's events, and refuses a merchant the client has no grant for", async () => {
    await emit(OTHER_MERCHANT, "payment.paid");
    const refused = await read(`merchant_id=${OTHER_MERCHANT}&after=0`, () => true);
    expect(refused.res.status).toBe(403);
    const { text } = await read(`merchant_id=${MERCHANT}&after=0`, (t) => t.includes(":keepalive"));
    expect(text).not.toContain(OTHER_MERCHANT);
  });

  it("rejects bad input and a missing token with the error body", async () => {
    expect((await read(`merchant_id=nope`, () => true)).res.status).toBe(400);
    expect((await read(`merchant_id=${MERCHANT}&types=PAYMENT`, () => true)).res.status).toBe(400);
    expect((await read(`merchant_id=${MERCHANT}`, () => true, { "last-event-id": "abc" })).res.status).toBe(400);
    expect((await app.request(`/v1/stream?merchant_id=${MERCHANT}`)).status).toBe(401);
  });
});
