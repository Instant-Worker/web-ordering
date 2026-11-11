import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deliverDue, signBody } from "../src/deliveries.ts";
import { isPublicIp, publicWebhookUrl } from "../src/outbound.ts";
import { decryptSecret, encryptSecret } from "../src/secrets.ts";
import {
  BASE_URL,
  makeWorld,
  MERCHANT,
  paymentBody,
  type World,
} from "./helpers.ts";

const URL_OK = "https://client.example.com/hooks/pay";
let w: World;
let n = 0;
const subscribe = (
  over: Record<string, unknown> = {},
  as: "main" | "other" = "main",
) =>
  w.call("POST", "/v1/subscriptions", { body: { url: URL_OK, ...over }, as });
const pay = () =>
  w.call("POST", "/v1/payments", { body: paymentBody(), key: `k-${++n}` });
const minutes = (m: number) =>
  (w.clock.now = new Date(w.clock.now.getTime() + m * 60_000));
const deliveries = (id: string, status?: string) =>
  w
    .call(
      "GET",
      `/v1/subscriptions/${id}/deliveries${status ? `?status=${status}` : ""}`,
    )
    .then((r) => r.body.data as any[]);

describe.skipIf(!BASE_URL)("outgoing webhooks", () => {
  beforeAll(async () => {
    w = await makeWorld("webhook_out");
  });
  afterAll(() => w.close());

  it("signs the body as t=<unix>,v1=hmac(t.body) and never returns the secret again", async () => {
    const sub = (await subscribe()).body;
    expect(sub.signing_secret).toMatch(/^whsec_/);
    expect(
      JSON.stringify((await w.call("GET", "/v1/subscriptions")).body),
    ).not.toContain(sub.signing_secret);
    const stored = await w.db
      .selectFrom("subscriptions_out")
      .select("signing_secret_enc")
      .where("subscription_id", "=", sub.subscription_id)
      .executeTakeFirstOrThrow();
    expect(
      stored.signing_secret_enc.includes(Buffer.from(sub.signing_secret)),
    ).toBe(false);

    await pay();
    w.sink.calls.length = 0;
    expect(await deliverDue(w.deps)).toBe(1); // payment.created; payment.pending waits for it
    expect(await deliverDue(w.deps)).toBe(1);
    const first = w.sink.calls[0]!;
    const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(
      first.headers["pay-signature"]!,
    )!;
    expect(Number(m[1])).toBe(Math.floor(w.clock.now.getTime() / 1000));
    expect(m[2]).toBe(
      createHmac("sha256", sub.signing_secret)
        .update(`${m[1]}.${first.body}`)
        .digest("hex"),
    );
    expect(first.url).toBe(URL_OK);
    expect(JSON.parse(first.body)).toMatchObject({
      type: "payment.created",
      merchant_id: MERCHANT,
    });
    expect((await deliveries(sub.subscription_id, "delivered")).length).toBe(2);
    await w.call("DELETE", `/v1/subscriptions/${sub.subscription_id}`);
  });

  it("sends only the chosen event types, and only for merchants the client may see", async () => {
    const only = (await subscribe({ event_types: ["payment.paid"] })).body;
    const other = (await subscribe({}, "other")).body; // granted another merchant
    await pay();
    expect(await deliveries(only.subscription_id)).toEqual([]);
    expect(
      await w.db
        .selectFrom("deliveries_out")
        .select("delivery_id")
        .where("subscription_id", "=", other.subscription_id)
        .execute(),
    ).toEqual([]);
    expect(
      (
        await w.call(
          "GET",
          `/v1/subscriptions/${only.subscription_id}/deliveries`,
          { as: "other" },
        )
      ).status,
    ).toBe(404);
    await w.call("DELETE", `/v1/subscriptions/${only.subscription_id}`);
    await w.call("DELETE", `/v1/subscriptions/${other.subscription_id}`, {
      as: "other",
    });
  });

  it("retries on the 1m, 5m, 15m, 1h, 3h, 6h, 12h, 24h schedule, then marks the delivery dead; replay starts it over", async () => {
    const sub = (await subscribe({ event_types: ["payment.created"] })).body;
    await pay();
    w.sink.answer = 500;
    for (const wait of [1, 5, 15, 60, 180, 360, 720, 1440]) {
      expect(await deliverDue(w.deps)).toBe(1);
      expect(await deliverDue(w.deps)).toBe(0); // not due, and leased
      const d = (await deliveries(sub.subscription_id))[0];
      expect(d).toMatchObject({ status: "pending", response_code: 500 });
      expect(
        new Date(d.next_attempt_at).getTime() - w.clock.now.getTime(),
      ).toBe(wait * 60_000);
      minutes(wait);
    }
    expect(await deliverDue(w.deps)).toBe(1);
    const dead = (await deliveries(sub.subscription_id))[0];
    expect(dead).toMatchObject({ status: "dead", attempt: 9 });
    expect(await deliverDue(w.deps)).toBe(0);

    w.sink.answer = new Error("connection reset");
    expect(
      (await w.call("POST", `/v1/deliveries/${dead.delivery_id}/replay`))
        .status,
    ).toBe(200);
    expect(await deliverDue(w.deps)).toBe(1);
    expect((await deliveries(sub.subscription_id))[0]).toMatchObject({
      status: "pending",
      attempt: 1,
      response_code: null,
    });
    w.sink.answer = 204;
    minutes(1);
    await deliverDue(w.deps);
    expect((await deliveries(sub.subscription_id))[0]).toMatchObject({
      status: "delivered",
      attempt: 2,
      response_code: 204,
    });
    expect(
      (await w.call("POST", `/v1/deliveries/${dead.delivery_id}/replay`))
        .status,
    ).toBe(409);
    expect(
      (
        await w.call("POST", `/v1/deliveries/${dead.delivery_id}/replay`, {
          as: "other",
        })
      ).status,
    ).toBe(404);
    w.sink.answer = 200;
    await w.call("DELETE", `/v1/subscriptions/${sub.subscription_id}`);
  });

  it("holds the next event of a payment until the earlier one is done", async () => {
    const sub = (await subscribe()).body;
    await pay(); // created (seq a) then pending (seq b), same payment
    w.sink.calls.length = 0;
    w.sink.answer = 500;
    expect(await deliverDue(w.deps)).toBe(1); // only the first is sent
    expect(w.sink.calls.map((c) => JSON.parse(c.body).type)).toEqual([
      "payment.created",
    ]);
    w.sink.answer = 200;
    minutes(1);
    expect(await deliverDue(w.deps)).toBe(1); // the first succeeds
    expect(await deliverDue(w.deps)).toBe(1); // now the second goes
    expect(w.sink.calls.map((c) => JSON.parse(c.body).type)).toEqual([
      "payment.created",
      "payment.created",
      "payment.pending",
    ]);
    await w.call("DELETE", `/v1/subscriptions/${sub.subscription_id}`);
  });

  it("ends pending deliveries when the subscription is disabled", async () => {
    const sub = (await subscribe()).body;
    await pay();
    await w.call("DELETE", `/v1/subscriptions/${sub.subscription_id}`);
    w.sink.calls.length = 0;
    expect(await deliverDue(w.deps)).toBe(0);
    expect((await deliveries(sub.subscription_id, "pending")).length).toBe(0);
    expect((await deliveries(sub.subscription_id, "dead")).length).toBe(2);
    await pay();
    expect((await deliveries(sub.subscription_id)).length).toBe(2); // nothing new for a disabled subscription
  });

  it("refuses an address that is not public https", async () => {
    for (const url of [
      "http://client.example.com/h",
      "https://localhost/h",
      "https://10.0.0.5/h",
      "https://169.254.169.254/latest",
      "https://[::1]/h",
      "https://[::ffff:10.0.0.1]/h",
      "https://u:p@client.example.com/h",
      "nonsense",
    ]) {
      expect((await subscribe({ url })).status, url).toBe(400);
    }
    expect((await subscribe({ event_types: ["nope"] })).status).toBe(400);
  });
});

describe("outbound address rules", () => {
  it("knows public from private", () => {
    for (const ip of ["8.8.8.8", "203.0.113.9", "2606:4700::1111"])
      expect(isPublicIp(ip), ip).toBe(true);
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "not-an-ip",
    ])
      expect(isPublicIp(ip), ip).toBe(false);
    expect(publicWebhookUrl("https://client.example.com/a")).not.toBeNull();
    expect(publicWebhookUrl("https://8.8.8.8/a")).not.toBeNull();
  });
});

describe("secrets and signatures", () => {
  it("round-trips a secret and refuses a wrong key or a changed blob", () => {
    const key = Buffer.alloc(32, 1);
    const blob = encryptSecret(key, "whsec_x");
    expect(decryptSecret(key, blob)).toBe("whsec_x");
    expect(() => decryptSecret(Buffer.alloc(32, 2), blob)).toThrow();
    blob[blob.length - 1] ^= 1;
    expect(() => decryptSecret(key, blob)).toThrow();
  });

  it("signs with the documented form", () => {
    const sig = signBody("s", '{"a":1}', new Date(1_700_000_000_000));
    expect(sig).toBe(
      `t=1700000000,v1=${createHmac("sha256", "s").update('1700000000.{"a":1}').digest("hex")}`,
    );
  });
});
