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

/**
 * Opens the stream and reads until `done(text)` is true, then aborts it. `afterOpen` runs once the server has answered, which is after it
 * took its start cursor, so an event emitted there is never lost to a slow start. The deadline is checked on every read: a stream that
 * keeps sending keepalives but never the event fails after 3 s instead of reading until the test timeout.
 */
async function read(query: string, done: (text: string) => boolean, headers: Record<string, string> = {}, as: "main" | "other" = "main", afterOpen?: () => Promise<void>) {
  const ac = new AbortController();
  const res = await app.request(`/v1/stream?${query}`, { headers: { authorization: `Bearer ${await token(as)}`, ...headers }, signal: ac.signal });
  if (res.status !== 200) return { res, text: await res.text() };
  const reader = res.body!.getReader();
  let text = "";
  const deadline = Date.now() + 3_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await afterOpen?.();
    while (!done(text)) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`Stream gave no expected event within 3 s. Got: ${JSON.stringify(text)}`);
      const next = await Promise.race([reader.read(), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`Stream gave no expected event within 3 s. Got: ${JSON.stringify(text)}`)), left)))]);
      clearTimeout(timer);
      if (next.done) break;
      text += new TextDecoder().decode(next.value);
    }
  } finally {
    clearTimeout(timer);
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
    const { res, text } = await read(`merchant_id=${MERCHANT}`, (t) => ids(t).length >= 3, { "last-event-id": String(head - 2) }, "main", () => emit(MERCHANT, "refund.created", P1));
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(ids(text)).toEqual([head - 1, head, head + 1]);
    expect(text).toContain("event: payment.created\n");
    expect(text).toContain(`data: {"event_id":`);
  });

  it("with no cursor follows from now and does not replay history", async () => {
    const head = (await w.db.selectFrom("merchant_event_cursors").select("last_seq").where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow()).last_seq;
    const { text } = await read(`merchant_id=${MERCHANT}`, (t) => ids(t).length >= 1, {}, "main", () => emit(MERCHANT, "payment.paid", P2));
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

  it("opens with a one-use ticket instead of the bearer token, and a ticket is not a bearer token", async () => {
    const ticketRes = await app.request("/v1/stream/tickets", { method: "POST", headers: { authorization: `Bearer ${await token()}` } });
    expect(ticketRes.status).toBe(200);
    const { ticket, expires_in } = (await ticketRes.json()) as { ticket: string; expires_in: number };
    expect(expires_in).toBe(60);

    const open = () => app.request(`/v1/stream?merchant_id=${MERCHANT}&ticket=${ticket}`);
    const first = await open();
    expect(first.status).toBe(200);
    await first.body!.cancel();
    expect((await open()).status).toBe(401);
    expect((await app.request("/v1/payments", { headers: { authorization: `Bearer ${ticket}` } })).status).toBe(401);
    expect((await app.request(`/v1/stream?merchant_id=${MERCHANT}&ticket=nope`)).status).toBe(401);
    expect((await app.request("/v1/stream/tickets", { method: "POST" })).status).toBe(401);
  });

  it("refuses a ticket for a merchant the client has no grant for", async () => {
    const { ticket } = (await (await app.request("/v1/stream/tickets", { method: "POST", headers: { authorization: `Bearer ${await token()}` } })).json()) as { ticket: string };
    expect((await app.request(`/v1/stream?merchant_id=${OTHER_MERCHANT}&ticket=${ticket}`)).status).toBe(403);
  });

  it("filters by store", async () => {
    const S1 = "00000000-0000-7000-8000-0000000000b1";
    const S2 = "00000000-0000-7000-8000-0000000000b2";
    const a = (await w.call("POST", "/v1/payments", { body: paymentBody({ store_id: S1 }), key: "s1" })).body.payment_id;
    const b = (await w.call("POST", "/v1/payments", { body: paymentBody({ store_id: S2 }), key: "s2" })).body.payment_id;
    const base = (await w.db.selectFrom("merchant_event_cursors").select("last_seq").where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow()).last_seq;
    await emit(MERCHANT, "payment.paid", b);
    await emit(MERCHANT, "payment.paid", null);
    await emit(MERCHANT, "payment.paid", a);
    const { text } = await read(`merchant_id=${MERCHANT}&after=${base}&store_ids=${S1}`, (t) => ids(t).length >= 1);
    expect(ids(text)).toEqual([base + 3]);
    expect((await read(`merchant_id=${MERCHANT}&store_ids=nope`, () => true)).res.status).toBe(400);
  });

  it("limits open streams per client, and frees a slot when one closes", async () => {
    const limited = createApp(w.deps, loadKeys(), {}, { ...FAST, maxPerClient: 2 });
    const login = await limited.request("/v1/auth/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: "00000000-0000-7000-8000-0000000000c1", client_secret: "test-secret" }) });
    const headers = { authorization: `Bearer ${((await login.json()) as { access_token: string }).access_token}` };
    const open = () => limited.request(`/v1/stream?merchant_id=${MERCHANT}`, { headers });
    const one = await open();
    const two = await open();
    expect(one.status).toBe(200);
    expect(two.status).toBe(200);
    const third = await open();
    expect(third.status).toBe(429);
    expect(((await third.json()) as { error: { code: string } }).error.code).toBe("too_many_streams");
    await one.body!.cancel();
    const again = await open();
    expect(again.status).toBe(200);
    await again.body!.cancel();
    await two.body!.cancel();
  });
});
