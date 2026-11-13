import { describe, expect, it } from "vitest";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import { PayPaymentProvider, type PayHttpRequest, type PayHttpResponse } from "@/server/payments/pay/client";

/* PAY-07: the merchant-setup calls Studio's Servana Pay screens make, through the same client as checkout. */

const MERCHANT = "00000000-0000-7000-8000-0000000000a1";
const config = { baseUrl: "https://pay.test/v1", clientId: "c1", clientSecret: "s3cret" };

function fake(answer: (req: PayHttpRequest) => PayHttpResponse) {
  const calls: PayHttpRequest[] = [];
  const transport = async (req: PayHttpRequest) => {
    calls.push(req);
    if (req.url.endsWith("/auth/token")) return { status: 200, body: { access_token: `t${calls.length}`, expires_in: 600 } };
    return answer(req);
  };
  return { calls, pay: new PayPaymentProvider(config, MERCHANT, transport) };
}
const body = (req: PayHttpRequest) => (req.body ? JSON.parse(req.body) : undefined);

describe("Pay merchant setup client", () => {
  it("reads the setup of its own merchant", async () => {
    const { calls, pay } = fake(() => ({ status: 200, body: { stores: [{ store_id: "s", name: "A" }], gateways: [] } }));
    expect((await pay.getSetup()).stores).toHaveLength(1);
    expect(calls[1]).toMatchObject({ method: "GET", url: `https://pay.test/v1/merchants/${MERCHANT}/setup` });
  });

  it("registers a store, connects a gateway, and sets a method for every store with its limits", async () => {
    const { calls, pay } = fake(() => ({ status: 200, body: {} }));
    await pay.putStore("00000000-0000-7000-8000-0000000000b1", "Cabang A");
    await pay.connectGateway("singapay");
    await pay.putMethod("singapay", "qris", { enabled: true, minAmount: 1000, maxAmount: null });
    await pay.putAccount("singapay", "1234");
    await pay.putMethod("singapay", "qris", { enabled: false, minAmount: null, maxAmount: null, storeId: "00000000-0000-7000-8000-0000000000b1" });
    await pay.clearMethod("singapay", "qris", "00000000-0000-7000-8000-0000000000b1");
    const [, store, gateway, method, account, storeMethod, cleared] = calls;
    expect(store).toMatchObject({ method: "PUT", url: `https://pay.test/v1/merchants/${MERCHANT}/stores/00000000-0000-7000-8000-0000000000b1` });
    expect(body(store!)).toEqual({ name: "Cabang A" });
    expect(gateway).toMatchObject({ method: "PUT", url: `https://pay.test/v1/merchants/${MERCHANT}/gateways/singapay` });
    expect(method).toMatchObject({ method: "PUT", url: `https://pay.test/v1/merchants/${MERCHANT}/gateways/singapay/methods/qris` });
    expect(body(method!)).toEqual({ enabled: true, store_id: null, min_amount: 1000, max_amount: null });
    expect(account).toMatchObject({ method: "PUT", url: `https://pay.test/v1/merchants/${MERCHANT}/gateways/singapay/account` });
    expect(body(account!)).toEqual({ account_id: "1234" });
    expect(body(storeMethod!)).toEqual({ enabled: false, store_id: "00000000-0000-7000-8000-0000000000b1", min_amount: null, max_amount: null });
    expect(cleared).toMatchObject({ method: "DELETE", url: `https://pay.test/v1/merchants/${MERCHANT}/gateways/singapay/methods/qris?store_id=00000000-0000-7000-8000-0000000000b1` });
  });

  it("starts a test (201) and reads its state", async () => {
    const started = { test_id: "t1", provider: "singapay", method: "qris", amount: 10_000, instruction: { kind: "qr_string", value: "QR" }, expires_at: "2026-11-11T07:00:00Z" };
    const { pay } = fake((req) => (req.method === "POST" ? { status: 201, body: started } : { status: 200, body: { test_id: "t1", state: "paid", paid_amount: 10_000 } }));
    expect((await pay.startTest("singapay")).test_id).toBe("t1");
    expect(await pay.checkTest("singapay", "t1")).toBe("paid");
  });

  it("keeps Pay's code, status and message in the error, and marks faults retryable", async () => {
    const refused = fake(() => ({ status: 409, body: { error: { code: "gateway_not_connected", message: "Connect singapay first" } } }));
    const error = await refused.pay.putMethod("singapay", "qris", { enabled: true, minAmount: null, maxAmount: null }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaymentProviderError);
    expect(error).toMatchObject({ retryable: false, detail: { status: 409, code: "gateway_not_connected", message: "Connect singapay first" } });

    const down = fake(() => ({ status: 503, body: null }));
    expect(await down.pay.getSetup().catch((e: PaymentProviderError) => e.retryable)).toBe(true);
  });

  it("refuses an answer in a shape it does not know", async () => {
    const odd = fake(() => ({ status: 200, body: { hello: "world" } }));
    expect(await odd.pay.getSetup().catch((e: PaymentProviderError) => (e.detail as { code: string }).code)).toBe("bad_response");
  });
});
