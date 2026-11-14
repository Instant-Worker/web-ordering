import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSingapayAdapter, singapayCredentialsFromEnv } from "../src/adapters/singapay/adapter.ts";
import { webhookStringToSign } from "../src/adapters/singapay/signature.ts";
import type { SingapayHttpRequest, SingapayHttpResponse } from "../src/adapters/singapay/transport.ts";
import { createApp } from "../src/app.ts";
import { loadKeys } from "../src/auth.ts";
import { BASE_URL, MERCHANT, makeWorld, paymentBody, type World } from "./helpers.ts";

const ENDPOINT = "/v1/webhooks/singapay";
const SECRET = "singapay-test-secret";
const CREDENTIALS = { environment: "sandbox" as const, clientId: "cid", clientSecret: SECRET, apiKey: "key", hmacKey: null, accountId: null };
const SG_CONFIG = "00000000-0000-7000-8000-0000000000f2";

/** Singapay as the adapter sees it: it makes QRs and answers the status of a transaction the test moves. */
function fakeSingapay() {
  const txns = new Map<string, { id: number; ref: string; amount: number; status: string }>();
  const state = { statusDown: false, calls: [] as SingapayHttpRequest[], next: 9000 };
  const transport = async (req: SingapayHttpRequest): Promise<SingapayHttpResponse> => {
    state.calls.push(req);
    if (req.url.endsWith("/access-token/b2b")) return { status: 200, body: { data: { access_token: "tok", expires_in: 3600 } } };
    if (req.method === "POST" && req.url.endsWith("/generate-qr")) {
      const body = JSON.parse(req.body!);
      const t = { id: ++state.next, ref: body.merchant_reff_no as string, amount: body.amount as number, status: "open" };
      txns.set(String(t.id), t);
      return { status: 201, body: { data: { id: t.id, qr_data: `SGQR:${t.ref}`, merchant_reff_no: t.ref } } };
    }
    const id = req.url.split("/").at(-1)!;
    if (state.statusDown) return { status: 503, body: null };
    const t = txns.get(id);
    if (!t) return { status: 404, body: null };
    return { status: 200, body: { data: { id: t.id, merchant_reff_no: t.ref, status_computed: t.status, total_amount: t.amount } } };
  };
  return { transport, txns, state, pay: (ref: string, amount?: number) => { const t = [...txns.values()].find((x) => x.ref === ref)!; t.status = "success"; if (amount) t.amount = amount; } };
}

function signed(body: unknown, over: { key?: string; timestamp?: string; token?: string } = {}) {
  const raw = JSON.stringify(body);
  const timestamp = over.timestamp ?? String(Math.floor(new Date("2026-11-10T12:00:00Z").getTime() / 1000));
  const token = over.token ?? "random-bearer";
  const toSign = webhookStringToSign(raw, ENDPOINT, token, timestamp)!;
  const signature = createHmac("sha512", over.key ?? SECRET).update(toSign).digest("hex");
  return { raw, headers: { "content-type": "application/json", "x-signature": signature, "x-timestamp": timestamp, authorization: `Bearer ${token}` } };
}
const notice = (id: number, ref: string, amount: number, status = "paid") => ({ event: "qris-acquirer-transaction", data: { transaction: { id, reff_no: `R${id}`, merchant_reff_no: ref, status, total_amount: { value: amount, currency: "IDR" } } } });

let w: World;
let sg: ReturnType<typeof fakeSingapay>;
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  w = await makeWorld("singapay");
  sg = fakeSingapay();
  w.deps.adapters.singapay = createSingapayAdapter({ credentials: CREDENTIALS, transport: sg.transport, clock: () => w.clock.now });
  await w.db.insertInto("provider_configs").values({ provider_config_id: SG_CONFIG, merchant_id: MERCHANT, provider: "singapay", environment: "sandbox", status: "active", config: JSON.stringify({ accountId: "01ACCOUNT" }) }).execute();
  // Singapay answers for qris; the fake gateway (priority 100 by default) is moved behind it.
  await w.db.updateTable("enabled_methods").set({ priority: 200 }).where("method", "=", "qris").execute();
  await w.db.insertInto("enabled_methods").values({ enabled_method_id: "00000000-0000-7000-8000-0000000000e3", merchant_id: MERCHANT, provider_config_id: SG_CONFIG, method: "qris", priority: 1 }).execute();
  app = createApp(w.deps, loadKeys(), { singapay: { keys: [SECRET], endpoint: ENDPOINT } });
});
afterAll(async () => {
  await w?.close();
});

let k = 0;
async function create() {
  const res = await w.call("POST", "/v1/payments", { body: paymentBody(), key: `sg-${++k}` });
  expect(res.status).toBe(201);
  const attempt = await w.db.selectFrom("attempts").selectAll().where("payment_id", "=", res.body.payment_id).executeTakeFirstOrThrow();
  return { id: res.body.payment_id as string, attempt, body: res.body };
}
const post = async (s: { raw: string; headers: Record<string, string> }) => {
  const res = await app.request(ENDPOINT, { method: "POST", headers: s.headers, body: s.raw });
  return { status: res.status, body: (await res.json()) as { outcome?: string } };
};
const status = async (id: string) => (await w.call("GET", `/v1/payments/${id}`)).body.status as string;
const charges = async (id: string) => (await w.db.selectFrom("ledger_entries").select("amount").where("payment_id", "=", id).where("entry_type", "=", "charge").execute()).length;

describe.skipIf(!BASE_URL)("Singapay sandbox adapter and webhook", () => {
  it("makes a QRIS charge at Singapay and keeps its transaction id", async () => {
    const p = await create();
    expect(p.attempt.provider).toBe("singapay");
    expect(p.body.instruction).toMatchObject({ kind: "qr_string", value: `SGQR:${p.attempt.provider_ref}` });
    expect(p.attempt.provider_txn_id).toMatch(/^\d+$/);
    expect(JSON.parse(sg.state.calls.find((c) => c.url.endsWith("/generate-qr"))!.body!)).toMatchObject({ amount: 54_500, merchant_reff_no: p.attempt.provider_ref });
  });

  it("confirms a payment from the status check after a signed webhook, once", async () => {
    const p = await create();
    sg.pay(p.attempt.provider_ref);
    const s = signed(notice(Number(p.attempt.provider_txn_id), p.attempt.provider_ref, 54_500));
    expect(await post(s)).toEqual({ status: 200, body: { status: "success", outcome: "confirmed" } });
    expect(await status(p.id)).toBe("paid");
    expect(await post(s)).toMatchObject({ status: 200, body: { outcome: "duplicate" } });
    expect(await charges(p.id)).toBe(1);
  });

  it("does not mark a payment paid because the webhook body says so", async () => {
    const p = await create();
    const s = signed(notice(Number(p.attempt.provider_txn_id), p.attempt.provider_ref, 54_500));
    expect(await post(s)).toMatchObject({ status: 503, body: { outcome: "not_paid" } });
    expect(await status(p.id)).toBe("pending");
    // Singapay sends it again after it reports the payment paid: now it confirms.
    sg.pay(p.attempt.provider_ref);
    expect(await post(s)).toMatchObject({ body: { outcome: "confirmed" } });
    expect(await status(p.id)).toBe("paid");
  });

  it("answers the dashboard's unsigned test ping 200 and does nothing, but still refuses an unsigned event", async () => {
    const ping = { raw: JSON.stringify({ status: 200, success: true, data: "VA Payment Notification testing" }), headers: { "content-type": "application/json" } };
    expect(await post(ping)).toEqual({ status: 200, body: { status: "success", outcome: "test_ping" } });
    const p = await create();
    sg.pay(p.attempt.provider_ref);
    const unsigned = { raw: JSON.stringify(notice(Number(p.attempt.provider_txn_id), p.attempt.provider_ref, 54_500)), headers: { "content-type": "application/json" } };
    expect((await post(unsigned)).status).toBe(401);
    expect(await status(p.id)).toBe("pending");
  });

  it("refuses a bad signature, a missing signature and an old timestamp, and changes nothing", async () => {
    const p = await create();
    sg.pay(p.attempt.provider_ref);
    const body = notice(Number(p.attempt.provider_txn_id), p.attempt.provider_ref, 54_500);
    expect((await post(signed(body, { key: "wrong-key" }))).status).toBe(401);
    const bare = await post({ raw: JSON.stringify(body), headers: { "content-type": "application/json" } });
    expect(bare.status).toBe(401);
    expect((await post(signed(body, { timestamp: String(Math.floor(new Date("2026-11-10T11:00:00Z").getTime() / 1000)) }))).status).toBe(401);
    expect(await status(p.id)).toBe("pending");
    const kept = await w.db.selectFrom("webhook_events_in").select("verified").where("dedupe_key", "like", "unverified:%").execute();
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every((e) => e.verified === false)).toBe(true);
  });

  it("answers 503 when the status check fails, so Singapay sends it again", async () => {
    const p = await create();
    sg.pay(p.attempt.provider_ref);
    const s = signed(notice(Number(p.attempt.provider_txn_id), p.attempt.provider_ref, 54_500));
    sg.state.statusDown = true;
    expect((await post(s)).status).toBe(503);
    expect(await status(p.id)).toBe("pending");
    sg.state.statusDown = false;
    expect(await post(s)).toMatchObject({ status: 200, body: { outcome: "confirmed" } });
    expect(await status(p.id)).toBe("paid");
  });

  it("acknowledges a payment it does not know, and other events, without touching anything", async () => {
    expect(await post(signed(notice(1, "pay_unknown", 1000)))).toMatchObject({ status: 200, body: { outcome: "unknown_payment" } });
    expect(await post(signed({ event: "payment-link", data: {} }))).toMatchObject({ status: 200, body: { outcome: "ignored" } });
    expect(await post(signed({ nothing: true }))).toMatchObject({ status: 200, body: { outcome: "malformed" } });
  });

  it("records an overpayment in the ledger", async () => {
    const p = await create();
    sg.pay(p.attempt.provider_ref, 60_000);
    await post(signed(notice(Number(p.attempt.provider_txn_id), p.attempt.provider_ref, 60_000)));
    expect(await status(p.id)).toBe("paid");
    const ledger = await w.db.selectFrom("ledger_entries").select(["entry_type", "amount"]).where("payment_id", "=", p.id).orderBy("entry_type").execute();
    expect(ledger.map((l) => [l.entry_type, l.amount])).toEqual([["charge", 60_000], ["overpaid", 5_500]]);
  });

  it("picks the status up by polling too", async () => {
    const p = await create();
    sg.pay(p.attempt.provider_ref);
    w.clock.now = new Date(w.clock.now.getTime() + 10_000);
    expect((await w.call("GET", `/v1/payments/${p.id}?refresh=true`)).body.status).toBe("paid");
  });

  it("takes the receiving account from the environment when the provider config has none, and says so when neither has one", async () => {
    const request = { providerRef: "r", method: "qris", amount: 10_000, expireAt: new Date(), description: null, metadata: {}, idempotencyKey: "i" };
    const fromEnv = createSingapayAdapter({ credentials: { ...CREDENTIALS, accountId: "01ENVACCOUNT" }, transport: sg.transport });
    await expect(fromEnv.createCharge({ environment: "sandbox", config: {} }, request)).resolves.toBeTruthy();
    const none = createSingapayAdapter({ credentials: CREDENTIALS, transport: sg.transport });
    await expect(none.createCharge({ environment: "sandbox", config: {} }, request)).rejects.toThrow(/SINGAPAY_ACCOUNT_ID/);
  });

  it("serves the environment its credentials belong to: a live config on sandbox credentials is refused", async () => {
    const request = { providerRef: "r", method: "qris", amount: 10_000, expireAt: new Date(), description: null, metadata: {}, idempotencyKey: "i" };
    const calls = fakeSingapay();
    const sandbox = createSingapayAdapter({ credentials: CREDENTIALS, transport: calls.transport });
    await sandbox.createCharge({ environment: "sandbox", config: { accountId: "A" } }, request);
    expect(calls.state.calls.every((c) => c.url.startsWith("https://sandbox-payment-b2b.singapay.id/"))).toBe(true);
    await expect(sandbox.createCharge({ environment: "live", config: { accountId: "A" } }, request)).rejects.toThrow(/cannot charge a live merchant/);
    const live = createSingapayAdapter({ credentials: { ...CREDENTIALS, environment: "production" }, transport: calls.transport });
    await expect(live.createCharge({ environment: "sandbox", config: { accountId: "A" } }, request)).rejects.toThrow(/cannot charge a sandbox merchant/);
  });

  it("reads SINGAPAY_ENVIRONMENT: production is accepted, sandbox is the default, anything else is refused", () => {
    const base = { SINGAPAY_CLIENT_ID: "a", SINGAPAY_CLIENT_SECRET: "b", SINGAPAY_API_KEY: "c" };
    expect(singapayCredentialsFromEnv(base)?.environment).toBe("sandbox");
    expect(singapayCredentialsFromEnv({ ...base, SINGAPAY_ENVIRONMENT: "production" })?.environment).toBe("production");
    expect(() => singapayCredentialsFromEnv({ ...base, SINGAPAY_ENVIRONMENT: "prod" })).toThrow(/sandbox or production/);
  });

  it("production credentials send every call to the production host", async () => {
    const calls = fakeSingapay();
    const live = createSingapayAdapter({ credentials: { ...CREDENTIALS, environment: "production" }, transport: calls.transport });
    await live.createCharge({ environment: "live", config: { accountId: "A" } }, { providerRef: "r", method: "qris", amount: 10_000, expireAt: new Date(), description: null, metadata: {}, idempotencyKey: "i" });
    expect(calls.state.calls.length).toBeGreaterThan(0);
    expect(calls.state.calls.every((c) => c.url.startsWith("https://payment-b2b.singapay.id/"))).toBe(true);
  });

  it("a live deployment never uses a sandbox gateway config", async () => {
    w.deps.mode = "live";
    try {
      const res = await w.call("POST", "/v1/payments", { body: paymentBody(), key: `sg-live-${++k}` });
      expect(res.status).toBe(422);
      expect(res.body.error?.code ?? res.body.code).toBe("method_not_enabled");
    } finally {
      w.deps.mode = undefined;
    }
  });

  it("takes QRIS in either environment and refuses a method it does not do", async () => {
    const adapter = createSingapayAdapter({ credentials: CREDENTIALS, transport: sg.transport });
    expect(adapter.capabilities({ environment: "live", config: {} }).methods[0].method).toBe("qris");
    await expect(adapter.createCharge({ environment: "sandbox", config: { accountId: "A" } }, { providerRef: "r", method: "ewallet_gopay", amount: 10_000, expireAt: new Date(), description: null, metadata: {}, idempotencyKey: "i" })).rejects.toThrow(/cannot do ewallet_gopay/);
  });
});
