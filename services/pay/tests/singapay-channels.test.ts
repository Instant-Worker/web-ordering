import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSingapayAdapter, refusalOf } from "../src/adapters/singapay/adapter.ts";
import { parseSingapayNotification, SingapayNotificationError } from "../src/adapters/singapay/notification.ts";
import { webhookStringToSign } from "../src/adapters/singapay/signature.ts";
import type { SingapayHttpRequest, SingapayHttpResponse } from "../src/adapters/singapay/transport.ts";
import { createApp } from "../src/app.ts";
import { loadKeys } from "../src/auth.ts";
import { BASE_URL, MERCHANT, makeWorld, paymentBody, type World } from "./helpers.ts";

/* Singapay virtual account and e-wallet (PAY-12, #1426), against a fake that answers like the docs and OpenAPI file do. */

const ENDPOINT = "/v1/webhooks/singapay";
const SECRET = "singapay-test-secret";
const CREDENTIALS = { environment: "sandbox" as const, clientId: "cid", clientSecret: SECRET, apiKey: "key", hmacKey: null, accountId: null };
const SG_CONFIG = "00000000-0000-7000-8000-0000000000f2";

interface Va { id: string; number: string; ref: string; amount: number; bank: string; expiredAt: number; paid: boolean; processedAt: number }
interface Wallet { id: number; ref: string; amount: number; vendor: string; status: string }

function fakeSingapay() {
  const vas = new Map<string, Va>();
  const wallets = new Map<string, Wallet>();
  const state = { calls: [] as SingapayHttpRequest[], next: 100, statusDown: false, vaWord: "paid" };
  const transport = async (req: SingapayHttpRequest): Promise<SingapayHttpResponse> => {
    state.calls.push(req);
    const url = new URL(req.url);
    if (url.pathname.endsWith("/access-token/b2b")) return { status: 200, body: { data: { access_token: "tok", expires_in: 3600 } } };
    if (state.statusDown && req.method === "GET") return { status: 503, body: null };
    if (req.method === "POST" && /\/virtual-accounts\/[^/]+$/.test(url.pathname)) {
      const body = JSON.parse(req.body!);
      const va: Va = { id: `01VA${++state.next}`, number: `7872${String(state.next).padStart(12, "0")}`, ref: body.merchant_reff_no, amount: body.amount, bank: body.bank_code, expiredAt: Number(body.expired_at), paid: false, processedAt: 0 };
      vas.set(va.id, va);
      return { status: 200, body: { status: 200, success: true, data: { id: va.id, number: va.number, merchant_reff_no: va.ref, bank: { bank_code: va.bank }, amount: va.amount, amount_type: "closed", status: "active", kind: "temporary", current_usage: 0, expired_at: va.expiredAt } } };
    }
    if (req.method === "GET" && url.pathname.includes("/va-transactions/")) {
      const ref = url.searchParams.get("merchant_reff_no");
      const rows = [...vas.values()].filter((v) => v.ref === ref && v.paid).map((v) => ({ transaction_id: `T${v.id}`, merchant_reff_no: v.ref, va_number: v.number, status: state.vaWord, amount: { value: v.amount, currency: "IDR" }, processed_timestamp: String(v.processedAt) }));
      return { status: 200, body: { status: 200, success: true, data: rows } };
    }
    const vaMatch = /\/virtual-accounts\/[^/]+\/([^/]+)$/.exec(url.pathname);
    if (req.method === "GET" && vaMatch) {
      const va = vas.get(vaMatch[1]);
      return va ? { status: 200, body: { data: { id: va.id, number: va.number, merchant_reff_no: va.ref, status: "active", expired_at: va.expiredAt } } } : { status: 404, body: null };
    }
    if (req.method === "POST" && url.pathname.endsWith("/ewallet-native/create-order")) {
      const body = JSON.parse(req.body!);
      const t: Wallet = { id: ++state.next, ref: body.merchant_reff_no, amount: body.amount, vendor: body.ewallet_vendor, status: "open" };
      wallets.set(String(t.id), t);
      // OVO pushes the request to the payer's app and answers with no link, in status awaiting_push.
      if (t.vendor === "EWALLET_OVO") return { status: 200, body: { response_code: "SP-0000", data: { id: t.id, merchant_reff_no: t.ref, status: "awaiting_push", status_computed: "open", total_amount: t.amount, checkout_url: null } } };
      return { status: 200, body: { response_code: "SP-0000", data: { id: t.id, merchant_reff_no: t.ref, status: "open", status_computed: "open", total_amount: t.amount, checkout_url: `https://pay.example/c/${t.id}`, checkout_url_app: `dana://checkout/${t.id}` } } };
    }
    const wMatch = /\/ewallet-native\/[^/]+\/inquiry-status\/(\d+)$/.exec(url.pathname);
    if (req.method === "GET" && wMatch) {
      const t = wallets.get(wMatch[1]);
      return t ? { status: 200, body: { data: { id: t.id, merchant_reff_no: t.ref, status: t.status, status_computed: t.status, total_amount: t.amount } } } : { status: 404, body: null };
    }
    return { status: 404, body: null };
  };
  return {
    transport,
    vas,
    wallets,
    state,
    payVa: (ref: string, at = 1_700_000_000_000) => { const v = [...vas.values()].find((x) => x.ref === ref)!; v.paid = true; v.processedAt = at; },
    payWallet: (ref: string) => { [...wallets.values()].find((x) => x.ref === ref)!.status = "paid"; },
  };
}

function signed(body: unknown) {
  const raw = JSON.stringify(body);
  const timestamp = String(Math.floor((w?.clock.now ?? new Date()).getTime() / 1000));
  const toSign = webhookStringToSign(raw, ENDPOINT, "random-bearer", timestamp)!;
  const signature = createHmac("sha512", SECRET).update(toSign).digest("hex");
  return { raw, headers: { "content-type": "application/json", "x-signature": signature, "x-timestamp": timestamp, authorization: "Bearer random-bearer" } };
}
const vaNotice = (ref: string, amount: number) => ({ status: 200, success: true, event: "va-transaction", data: { transaction: { reff_no: ref, transaction_id: `T-${ref}`, type: "va", status: "paid", amount: { value: amount, currency: "IDR" } } } });
const walletNotice = (id: number, ref: string, gross: number, net = gross - 700) => ({ status: 200, success: true, event: "ewallet-native-transaction", data: { transaction: { id, reff_no: ref, merchant_reff_no: ref, status: "paid", amount: { value: net, currency: "IDR" }, total_amount: { value: gross, currency: "IDR" } } } });

describe("Singapay webhook shapes", () => {
  it("reads the three money-in events, taking the gross amount and our reference from the right field", () => {
    expect(parseSingapayNotification(vaNotice("pay_a", 50_000))).toMatchObject({ kind: "paid", source: "va", merchantReffNo: "pay_a", totalAmountRupiah: 50_000, transactionId: "T-pay_a" });
    expect(parseSingapayNotification(walletNotice(42, "pay_b", 20_000))).toMatchObject({ kind: "paid", source: "ewallet", merchantReffNo: "pay_b", totalAmountRupiah: 20_000, transactionId: "42" });
    expect(parseSingapayNotification({ event: "payment-link" })).toEqual({ kind: "ignored", event: "payment-link" });
  });

  it("refuses a non-paid status and an amount that is not whole rupiah", () => {
    expect(() => parseSingapayNotification({ event: "va-transaction", data: { transaction: { ...vaNotice("r", 1).data.transaction, status: "unpaid" } } })).toThrow(SingapayNotificationError);
    expect(() => parseSingapayNotification(vaNotice("r", 1000.5))).toThrow(SingapayNotificationError);
    expect(() => parseSingapayNotification({ event: "ewallet-native-transaction", data: { transaction: { id: 1, reff_no: "r", status: "paid", amount: { value: 1000, currency: "IDR" } } } })).toThrow(SingapayNotificationError);
  });
});

describe("Singapay capabilities", () => {
  const adapter = createSingapayAdapter({ credentials: CREDENTIALS, transport: async () => ({ status: 404, body: null }) });
  const caps = adapter.capabilities({ environment: "sandbox", config: {} });

  it("offers QRIS, a virtual account for each of the 12 banks, and OVO, ShopeePay and DANA, and card, but no GoPay", () => {
    const methods = caps.methods.map((m) => m.method);
    expect(methods).toContain("qris");
    expect(methods.filter((m) => m.startsWith("va_"))).toHaveLength(12);
    expect(methods).toEqual(expect.arrayContaining(["va_bca", "va_mandiri", "va_bsi", "ewallet_ovo", "ewallet_shopeepay", "ewallet_dana"]));
    expect(methods).not.toContain("ewallet_gopay");
    expect(methods).toContain("card");
  });

  it("keeps Singapay's limits and refuses a refund through the API", () => {
    expect(caps.methods.find((m) => m.method === "va_bca")).toMatchObject({ minAmount: 10_000, maxAmount: 10_000_000 });
    expect(caps.methods.find((m) => m.method === "ewallet_dana")).toMatchObject({ minAmount: 1_000, maxAmount: 20_000_000 });
    expect(caps.refund.unsupportedMethods).toEqual(expect.arrayContaining(["va_bca", "ewallet_dana", "qris"]));
  });
});

let w: World;
let sg: ReturnType<typeof fakeSingapay>;
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  if (!BASE_URL) return;
  w = await makeWorld("singapay_channels");
  sg = fakeSingapay();
  w.deps.adapters.singapay = createSingapayAdapter({ credentials: CREDENTIALS, transport: sg.transport, clock: () => w.clock.now });
  await w.db.insertInto("provider_configs").values({ provider_config_id: SG_CONFIG, merchant_id: MERCHANT, provider: "singapay", environment: "sandbox", status: "active", config: JSON.stringify({ accountId: "01ACCOUNT" }) }).execute();
  // Singapay answers these; the fake gateway keeps its own va_bca row behind it.
  await w.db.updateTable("enabled_methods").set({ priority: 200 }).where("method", "=", "va_bca").execute();
  let n = 0;
  for (const method of ["va_bca", "va_bni", "ewallet_dana", "ewallet_ovo"]) {
    await w.db.insertInto("enabled_methods").values({ enabled_method_id: `00000000-0000-7000-8000-0000000000d${++n}`, merchant_id: MERCHANT, provider_config_id: SG_CONFIG, method, priority: 1 }).execute();
  }
  app = createApp(w.deps, loadKeys(), { singapay: { keys: [SECRET], endpoint: ENDPOINT } });
});
afterAll(async () => {
  await w?.close();
});

let k = 0;
async function create(over: Record<string, unknown> = {}) {
  const res = await w.call("POST", "/v1/payments", { body: paymentBody(over), key: `sgc-${++k}` });
  const attempt = res.status === 201 ? await w.db.selectFrom("attempts").selectAll().where("payment_id", "=", res.body.payment_id).executeTakeFirstOrThrow() : null;
  return { res, id: res.body.payment_id as string, attempt: attempt! };
}
const post = async (s: { raw: string; headers: Record<string, string> }) => {
  const res = await app.request(ENDPOINT, { method: "POST", headers: s.headers, body: s.raw });
  return { status: res.status, body: (await res.json()) as { outcome?: string } };
};
const status = async (id: string) => (await w.call("GET", `/v1/payments/${id}`)).body.status as string;

describe.skipIf(!BASE_URL)("Singapay virtual account", () => {
  it("makes a temporary, closed, single-use VA and hands back its bank and number", async () => {
    const p = await create({ method: "va_bni", amount: 54_500 });
    expect(p.res.status).toBe(201);
    expect(p.attempt.provider).toBe("singapay");
    const sent = JSON.parse(sg.state.calls.find((c) => c.method === "POST" && c.url.includes("/virtual-accounts/"))!.body!);
    expect(sent).toMatchObject({ bank_code: "BNI", kind: "temporary", amount_type: "closed", amount: 54_500, max_usage: 1, merchant_reff_no: p.attempt.provider_ref });
    expect(sent.expired_at).toMatch(/^\d{13}$/);
    expect(p.res.body.instruction).toMatchObject({ kind: "va_number", bank: "bni", number: expect.stringMatching(/^\d{16}$/) });
    expect(p.attempt.provider_txn_id).toMatch(/^01VA/);
  });

  it("sends the payer's name (BCA refuses a virtual account without one), or Pelanggan when there is none", async () => {
    await create({ method: "va_bca", amount: 30_000, metadata: { customer_name: "Dewi" } });
    await create({ method: "va_bca", amount: 30_000 });
    const sent = sg.state.calls.filter((c) => c.method === "POST" && c.url.includes("/virtual-accounts/")).map((c) => JSON.parse(c.body!)).slice(-2);
    expect(sent.map((b) => b.name)).toEqual(["Dewi", "Pelanggan"]);
  });

  it("refuses an amount under Singapay's Rp10.000 minimum before calling Singapay", async () => {
    const before = sg.state.calls.length;
    const p = await create({ method: "va_bni", amount: 9_000 });
    expect(p.res.status).toBe(422);
    expect(p.res.body.error?.code).toBe("amount_out_of_range");
    // The client gets the numbers, so the guest page can say "minimal Rp10.000".
    expect(p.res.body.error?.details).toMatchObject({ min: 10_000 });
    expect(sg.state.calls.length).toBe(before);
  });


  it("confirms from the bank payment Singapay reports, not from the webhook body, and only once", async () => {
    const p = await create({ method: "va_bca", amount: 54_500 });
    const notice = signed(vaNotice(p.attempt.provider_ref, 54_500));
    // The webhook says paid but Singapay has no payment on this VA yet: nothing is confirmed, and Singapay sends it again.
    expect(await post(notice)).toMatchObject({ status: 503, body: { outcome: "not_paid" } });
    expect(await status(p.id)).toBe("pending");
    sg.payVa(p.attempt.provider_ref);
    expect(await post(notice)).toEqual({ status: 200, body: { status: "success", outcome: "confirmed" } });
    expect(await status(p.id)).toBe("paid");
    expect(await post(notice)).toMatchObject({ body: { outcome: "duplicate" } });
    const charges = await w.db.selectFrom("ledger_entries").select("amount").where("payment_id", "=", p.id).where("entry_type", "=", "charge").execute();
    expect(charges).toHaveLength(1);
  });

  it("reads a VA payment whichever status word the list uses, and a payment time in seconds as seconds", async () => {
    const p = await create({ method: "va_bca", amount: 54_500 });
    sg.state.vaWord = "success";
    sg.payVa(p.attempt.provider_ref, 1_700_000_000);
    try {
      const snap = await w.deps.adapters.singapay.getCharge({ environment: "sandbox", config: { accountId: "A" } }, p.attempt.provider_ref, { providerTxnId: p.attempt.provider_txn_id, method: "va_bca" });
      expect(snap).toMatchObject({ state: "paid", paidAmount: 54_500 });
      expect(snap.paidAt?.toISOString()).toBe("2023-11-14T22:13:20.000Z");
    } finally {
      sg.state.vaWord = "paid";
    }
  });

  it("keeps the amount Singapay reports: a VA paid short is not a full payment", async () => {
    const p = await create({ method: "va_bca", amount: 54_500 });
    sg.vas.get(p.attempt.provider_txn_id!)!.amount = 50_000;
    sg.payVa(p.attempt.provider_ref);
    await post(signed(vaNotice(p.attempt.provider_ref, 50_000)));
    expect(await status(p.id)).not.toBe("paid");
  });

  it("picks the payment up by polling and reads an expired VA as expired", async () => {
    const paid = await create({ method: "va_bca" });
    sg.payVa(paid.attempt.provider_ref);
    w.clock.now = new Date(w.clock.now.getTime() + 10_000);
    expect((await w.call("GET", `/v1/payments/${paid.id}?refresh=true`)).body.status).toBe("paid");

    const late = await create({ method: "va_bca" });
    const snap = await w.deps.adapters.singapay.getCharge({ environment: "sandbox", config: { accountId: "A" } }, late.attempt.provider_ref, { providerTxnId: late.attempt.provider_txn_id, method: "va_bca" });
    expect(snap.state).toBe("pending");
    w.clock.now = new Date(w.clock.now.getTime() + 3 * 3600_000);
    const after = await w.deps.adapters.singapay.getCharge({ environment: "sandbox", config: { accountId: "A" } }, late.attempt.provider_ref, { providerTxnId: late.attempt.provider_txn_id, method: "va_bca" });
    expect(after.state).toBe("expired");
  });

  it("answers 503 when Singapay's status check fails, so the webhook comes again", async () => {
    const p = await create({ method: "va_bca" });
    sg.payVa(p.attempt.provider_ref);
    sg.state.statusDown = true;
    try {
      expect(await post(signed(vaNotice(p.attempt.provider_ref, 54_500)))).toMatchObject({ status: 503, body: { outcome: "status_check_failed" } });
    } finally {
      sg.state.statusDown = false;
    }
    expect(await status(p.id)).toBe("pending");
  });

  it("never takes a payment made into another payment's VA", async () => {
    const a = await create({ method: "va_bca" });
    const b = await create({ method: "va_bca" });
    sg.payVa(b.attempt.provider_ref);
    // A webhook that names a's reference while only b's VA was paid does not confirm a.
    expect(await post(signed(vaNotice(a.attempt.provider_ref, 54_500)))).toMatchObject({ status: 503 });
    expect(await status(a.id)).toBe("pending");
  });
});

describe.skipIf(!BASE_URL)("Singapay e-wallet", () => {
  it("opens a checkout for the wallet and hands back its link and app link", async () => {
    const p = await create({ method: "ewallet_dana", amount: 25_000 });
    expect(p.res.status).toBe(201);
    const sent = JSON.parse(sg.state.calls.find((c) => c.url.endsWith("/ewallet-native/create-order"))!.body!);
    expect(sent).toMatchObject({ account_id: "01ACCOUNT", amount: 25_000, ewallet_vendor: "EWALLET_DANA", merchant_reff_no: p.attempt.provider_ref });
    expect(p.res.body.instruction).toMatchObject({ kind: "redirect_url", url: expect.stringMatching(/^https:\/\/pay\.example\/c\//), app_url: expect.stringMatching(/^dana:\/\//) });
    expect(p.attempt.provider_txn_id).toMatch(/^\d+$/);
  });

  it("confirms from the gross amount the status check reports, once", async () => {
    const p = await create({ method: "ewallet_dana", amount: 25_000 });
    const id = Number(p.attempt.provider_txn_id);
    const notice = signed(walletNotice(id, p.attempt.provider_ref, 25_000));
    expect(await post(notice)).toMatchObject({ status: 503, body: { outcome: "not_paid" } });
    sg.payWallet(p.attempt.provider_ref);
    expect(await post(notice)).toMatchObject({ status: 200, body: { outcome: "confirmed" } });
    expect(await status(p.id)).toBe("paid");
    expect(await post(notice)).toMatchObject({ body: { outcome: "duplicate" } });
  });

  it("OVO needs the payer's phone and sends it to Singapay", async () => {
    const without = await create({ method: "ewallet_ovo", amount: 25_000 });
    expect(without.res.status).toBe(422);
    expect(without.res.body.error?.code).toBe("phone_invalid");
    const withPhone = await create({ method: "ewallet_ovo", amount: 25_000, metadata: { customer_phone: "081234567890" } });
    expect(withPhone.res.status).toBe(201);
    const sent = sg.state.calls.filter((c) => c.url.endsWith("/ewallet-native/create-order")).map((c) => JSON.parse(c.body!)).at(-1);
    expect(sent).toMatchObject({ ewallet_vendor: "EWALLET_OVO", customer_phone: "081234567890" });
    // No link comes back: the payer approves it in the OVO app, so the instruction says so instead of failing.
    expect(withPhone.res.body.instruction).toMatchObject({ kind: "app_push", wallet: "ovo" });
  });

  it("refuses a method Singapay does not do (GoPay)", async () => {
    const adapter = createSingapayAdapter({ credentials: CREDENTIALS, transport: sg.transport });
    await expect(adapter.createCharge({ environment: "sandbox", config: { accountId: "A" } }, { providerRef: "r", method: "ewallet_gopay", amount: 10_000, expireAt: new Date(), description: null, metadata: {}, idempotencyKey: "i" })).rejects.toThrow(/cannot do/);
  });
});

describe("Singapay refusal reasons", () => {
  it("reads Singapay's own amount and phone refusals as 422 reasons, not as a gateway fault", () => {
    expect(refusalOf(422, "The amount must be at least 1500")).toBe("amount_too_low");
    expect(refusalOf(422, "Nominal melebihi batas")).toBe("amount_too_high");
    expect(refusalOf(400, "customer_phone is invalid")).toBe("phone_invalid");
    expect(refusalOf(500, "The amount must be at least 1500")).toBeUndefined();
    expect(refusalOf(422, "Nominal lebih dari batas")).toBe("amount_too_high");
    expect(refusalOf(422, "Amount must be between 1000 and 20000000")).toBeUndefined();
    expect(refusalOf(422, "Something else")).toBeUndefined();
  });
});
