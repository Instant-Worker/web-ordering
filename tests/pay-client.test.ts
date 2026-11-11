import { describe, expect, it } from "vitest";
import { createPayClient, payConfigFromEnv, PayError } from "@/server/payments/pay-client";

const config = { baseUrl: "https://pay.test", clientId: "c1", clientSecret: "s3cret" };
const MERCHANT = "00000000-0000-7000-8000-0000000000a1";

type Call = { method: string; url: string; auth: string | null; body: unknown };
function fakePay(answer: (call: Call) => { status: number; body: unknown }) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const call: Call = { method: init.method ?? "GET", url: String(input), auth: headers.get("authorization"), body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const { status, body } = call.url.endsWith("/v1/auth/token") ? { status: 200, body: { access_token: `t${calls.length}`, expires_in: 600 } } : answer(call);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe("payConfigFromEnv", () => {
  it("needs all three variables and an http(s) address, and drops a trailing slash", () => {
    expect(payConfigFromEnv({ PAY_URL: "https://pay.test/", PAY_CLIENT_ID: "a", PAY_CLIENT_SECRET: "b" })).toEqual({ baseUrl: "https://pay.test", clientId: "a", clientSecret: "b" });
    expect(payConfigFromEnv({ PAY_URL: "https://pay.test", PAY_CLIENT_ID: "a" })).toBeNull();
    expect(payConfigFromEnv({ PAY_URL: "pay.test", PAY_CLIENT_ID: "a", PAY_CLIENT_SECRET: "b" })).toBeNull();
    expect(payConfigFromEnv({})).toBeNull();
  });
});

describe("Pay client", () => {
  it("gets a token once and reuses it, sending the merchant's own path", async () => {
    const pay = fakePay(() => ({ status: 200, body: { stores: [], gateways: [] } }));
    const client = createPayClient(config, pay.fetchImpl, () => 1_000);
    await client.getSetup(MERCHANT);
    await client.getSetup(MERCHANT);
    expect(pay.calls.filter((c) => c.url.endsWith("/auth/token"))).toHaveLength(1);
    expect(pay.calls[0]!.body).toEqual({ client_id: "c1", client_secret: "s3cret" });
    expect(pay.calls[1]).toMatchObject({ method: "GET", url: `https://pay.test/v1/merchants/${MERCHANT}/setup`, auth: "Bearer t1" });
  });

  it("asks for a new token when the old one is about to expire, or Pay refuses it once", async () => {
    let clock = 0;
    let refuse = false;
    const pay = fakePay(() => (refuse ? ((refuse = false), { status: 401, body: { error: { code: "unauthorized", message: "x" } } }) : { status: 200, body: { stores: [], gateways: [] } }));
    const client = createPayClient(config, pay.fetchImpl, () => clock);
    await client.getSetup(MERCHANT);
    clock = 580_000;
    await client.getSetup(MERCHANT);
    expect(pay.calls.filter((c) => c.url.endsWith("/auth/token"))).toHaveLength(2);
    refuse = true;
    await client.getSetup(MERCHANT);
    expect(pay.calls.filter((c) => c.url.endsWith("/auth/token"))).toHaveLength(3);
  });

  it("sends the method switch with its limits and the store registration", async () => {
    const pay = fakePay(() => ({ status: 200, body: {} }));
    const client = createPayClient(config, pay.fetchImpl);
    await client.putMethod(MERCHANT, "singapay", "qris", { enabled: true, storeId: null, minAmount: 1000, maxAmount: null });
    await client.putStore(MERCHANT, "00000000-0000-7000-8000-0000000000b1", "Cabang A");
    expect(pay.calls[1]).toMatchObject({ method: "PUT", url: `https://pay.test/v1/merchants/${MERCHANT}/gateways/singapay/methods/qris`, body: { enabled: true, store_id: null, min_amount: 1000, max_amount: null } });
    expect(pay.calls[2]).toMatchObject({ method: "PUT", body: { name: "Cabang A" } });
  });

  it("turns Pay's error body into a PayError with its code and status", async () => {
    const pay = fakePay(() => ({ status: 403, body: { error: { code: "merchant_not_granted", message: "no", request_id: "r" } } }));
    const error = await createPayClient(config, pay.fetchImpl).getSetup(MERCHANT).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PayError);
    expect(error).toMatchObject({ code: "merchant_not_granted", status: 403 });
  });

  it("treats an unreachable Pay, a refused client, and an unknown answer shape as faults", async () => {
    const down = createPayClient(config, (async () => { throw new Error("offline"); }) as unknown as typeof fetch);
    expect(await down.getSetup(MERCHANT).catch((e: PayError) => e.code)).toBe("unreachable");

    const denied = (async () => new Response(JSON.stringify({ error: { code: "unauthorized" } }), { status: 401 })) as unknown as typeof fetch;
    expect(await createPayClient(config, denied).getSetup(MERCHANT).catch((e: PayError) => e.code)).toBe("unauthorized");

    const odd = fakePay(() => ({ status: 200, body: { hello: "world" } }));
    expect(await createPayClient(config, odd.fetchImpl).getSetup(MERCHANT).catch((e: PayError) => e.code)).toBe("bad_response");
    expect(await createPayClient(config, odd.fetchImpl).startTest(MERCHANT, "singapay").catch((e: PayError) => e.code)).toBe("bad_response");
  });

  it("reads a test's state and paid amount", async () => {
    const pay = fakePay(() => ({ status: 200, body: { test_id: "t", state: "paid", paid_amount: 10_000 } }));
    expect(await createPayClient(config, pay.fetchImpl).checkTest(MERCHANT, "singapay", "t")).toEqual({ state: "paid", paidAmount: 10_000 });
  });
});
