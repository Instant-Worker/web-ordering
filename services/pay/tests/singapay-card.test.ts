import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSingapayAdapter } from "../src/adapters/singapay/adapter.ts";
import type { SingapayHttpRequest, SingapayHttpResponse } from "../src/adapters/singapay/transport.ts";
import { BASE_URL, MERCHANT, makeWorld, paymentBody, type World } from "./helpers.ts";
import { sql } from "kysely";

/* Card payments (PAY-14): Singapay's sandbox test card goes to the gateway and nowhere else. */

const CREDENTIALS = { environment: "sandbox" as const, clientId: "cid", clientSecret: "secret", apiKey: "key", hmacKey: null, accountId: null };
const SG_CONFIG = "00000000-0000-7000-8000-0000000000f3";
const PAN = "4000000000001091";
const CVV = "737";
const card = {
  number: PAN,
  expiry: "1228",
  cvv: CVV,
  holder_name: "Sari Test",
  holder_email: "sari@example.test",
  billing: { name: "Sari Test", email: "sari@example.test", phone: "081234567890", address: "Jl. Uji 1", city: "Jakarta", state: "DKI Jakarta", postal_code: "12345", country: "ID" },
};

function fakeCards() {
  const state = { calls: [] as SingapayHttpRequest[], next: 500, threeDs: true, decline: false, timeout: false, echoCardInError: false, paid: new Set<string>(), cancelled: new Set<string>() };
  const refs = new Map<string, string>();
  const transport = async (req: SingapayHttpRequest): Promise<SingapayHttpResponse> => {
    state.calls.push(req);
    const url = new URL(req.url);
    if (url.pathname.endsWith("/access-token/b2b")) return { status: 200, body: { data: { access_token: "tok", expires_in: 3600 } } };
    if (req.method === "POST" && url.pathname.endsWith("/payment")) {
      const body = JSON.parse(req.body!);
      if (state.timeout) throw new Error("timeout");
      if (state.echoCardInError) return { status: 422, body: { error: { message: `card_number ${body.card_number} is invalid` } } };
      const id = ++state.next;
      refs.set(String(id), body.merchant_reff_no);
      if (state.decline) return { status: 200, body: { data: { id, merchant_reff_no: body.merchant_reff_no, status: "failed", action: "complete", requires_3ds: false } } };
      return { status: 200, body: { data: { id, merchant_reff_no: body.merchant_reff_no, status: "pending", action: state.threeDs ? "redirect" : "complete", requires_3ds: state.threeDs, payment_url: state.threeDs ? `https://3ds.example/p/${id}` : null } } };
    }
    const inquiry = /\/card\/[^/]+\/inquiry-status\/(\d+)$/.exec(url.pathname);
    if (req.method === "GET" && inquiry) {
      const id = inquiry[1]!;
      const status = state.cancelled.has(id) ? "refunded" : state.paid.has(id) ? "success" : "pending";
      return { status: 200, body: { data: { id: Number(id), merchant_reff_no: refs.get(id), status, status_computed: status, total_amount: 54_500 } } };
    }
    const cancel = /\/card\/[^/]+\/cancel\/(\d+)$/.exec(url.pathname);
    if (req.method === "PATCH" && cancel) {
      state.cancelled.add(cancel[1]!);
      return { status: 200, body: { data: { id: Number(cancel[1]), cancel_type: "refund" } } };
    }
    return { status: 404, body: null };
  };
  return { transport, state };
}

let w: World;
let sg: ReturnType<typeof fakeCards>;
beforeAll(async () => {
  if (!BASE_URL) return;
  w = await makeWorld("singapay_card");
  sg = fakeCards();
  w.deps.adapters.singapay = createSingapayAdapter({ credentials: CREDENTIALS, transport: sg.transport, clock: () => w.clock.now });
  await w.db.insertInto("provider_configs").values({ provider_config_id: SG_CONFIG, merchant_id: MERCHANT, provider: "singapay", environment: "sandbox", status: "active", config: JSON.stringify({ accountId: "01ACCOUNT" }) }).execute();
  await w.db.insertInto("enabled_methods").values({ enabled_method_id: "00000000-0000-7000-8000-0000000000d9", merchant_id: MERCHANT, provider_config_id: SG_CONFIG, method: "card", priority: 1 }).execute();
});
afterAll(async () => {
  await w?.close();
});

let k = 0;
const pay = (over: Record<string, unknown> = {}, key = `card-${++k}`) => w.call("POST", "/v1/payments", { body: { ...paymentBody({ method: "card" }), card, ...over }, key });

/** Every row of every table, as text: the card number and CVV must be in none of it. */
async function wholeDatabase(): Promise<string> {
  const tables = (await sql<{ table_name: string }>`select table_name from information_schema.tables where table_schema = 'public'`.execute(w.db)).rows;
  let all = "";
  for (const { table_name } of tables) all += JSON.stringify((await sql`select * from ${sql.table(table_name)}`.execute(w.db)).rows);
  return all;
}

describe.skipIf(!BASE_URL)("Singapay card", () => {
  it("sends the card and billing address to Singapay and hands back the 3-D Secure page", async () => {
    const res = await pay();
    expect(res.status).toBe(201);
    expect(res.body.instruction).toMatchObject({ kind: "redirect_url", url: expect.stringMatching(/^https:\/\/3ds\.example\/p\/\d+$/) });
    const sent = JSON.parse(sg.state.calls.filter((c) => c.url.endsWith("/payment")).at(-1)!.body!);
    expect(sent).toMatchObject({ card_number: PAN, card_expiry: "1228", card_cvv: CVV, card_holder_name: "Sari Test", customer_country: "ID", customer_postal_code: "12345", amount: 54_500 });
  });

  it("takes a card with no 3-D Secure step as processing, and a declined card as a failure", async () => {
    sg.state.threeDs = false;
    expect((await pay()).body.instruction).toEqual({ kind: "card_processing" });
    sg.state.threeDs = true;
    sg.state.decline = true;
    const declined = await pay();
    expect(declined.status).toBe(402);
    expect(declined.body.error?.code ?? declined.body.code).toBe("card_declined");
    sg.state.decline = false;
  });

  it("never keeps the card number or CVV: not in a table, an answer, an event or the idempotency key", async () => {
    const res = await pay();
    expect(JSON.stringify(res.body)).not.toContain(PAN);
    const dump = await wholeDatabase();
    expect(dump).not.toContain(PAN);
    expect(dump).not.toContain(`"${CVV}"`);
    expect(dump).not.toContain("1228");
  });

  it("does not charge the card twice for the same Idempotency-Key", async () => {
    const before = sg.state.calls.filter((c) => c.url.endsWith("/payment")).length;
    const body = { ...paymentBody({ method: "card" }), card };
    const first = await w.call("POST", "/v1/payments", { body, key: "card-same" });
    const again = await w.call("POST", "/v1/payments", { body, key: "card-same" });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(sg.state.calls.filter((c) => c.url.endsWith("/payment")).length).toBe(before + 1);
  });

  it("keeps a card number that Singapay repeats in its own error out of Pay's error", async () => {
    sg.state.echoCardInError = true;
    const res = await pay();
    sg.state.echoCardInError = false;
    expect(res.status).toBe(402);
    expect(JSON.stringify(res.body)).not.toContain(PAN);
  });

  it("refuses a card with another method, a card method without a card, and a bad card without echoing it", async () => {
    expect((await pay({ method: "qris" })).status).toBe(400);
    expect((await w.call("POST", "/v1/payments", { body: paymentBody({ method: "card" }), key: `card-${++k}` })).status).toBe(400);
    const bad = await pay({ card: { ...card, number: "4000-0000-0000-1091", cvv: "12" } });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toContain("4000-0000");
  });

  it("is paid only when the status check says so,", async () => {
    const res = await pay();
    const attempt = await w.db.selectFrom("attempts").selectAll().where("payment_id", "=", res.body.payment_id).executeTakeFirstOrThrow();
    expect((await w.call("GET", `/v1/payments/${res.body.payment_id}?refresh=true`)).body.status).toBe("pending");
    sg.state.paid.add(attempt.provider_txn_id!);
    w.clock.now = new Date(w.clock.now.getTime() + 10_000);
    expect((await w.call("GET", `/v1/payments/${res.body.payment_id}?refresh=true`)).body.status).toBe("paid");
  });

  it("refunds a whole card payment through Singapay's cancel call, and only that", async () => {
    const adapter = createSingapayAdapter({ credentials: CREDENTIALS, transport: sg.transport });
    const cfg = { environment: "sandbox" as const, config: { accountId: "A" } };
    expect(adapter.capabilities(cfg).refund).toMatchObject({ full: true, partial: false });
    expect(await adapter.refund!(cfg, { providerRef: "r", providerTxnId: "777", amount: 54_500, reason: "x", idempotencyKey: "k" })).toMatchObject({ outcome: "succeeded" });
    expect(sg.state.calls.at(-1)).toMatchObject({ method: "PATCH" });
    expect(sg.state.calls.at(-1)!.url).toMatch(/\/card\/A\/cancel\/777$/);
  });

  it("keeps a card charge that got no answer: recorded for reconciliation, pending, and not charged again on a retry", async () => {
    sg.state.timeout = true;
    const body = { ...paymentBody({ method: "card" }), card };
    const first = await w.call("POST", "/v1/payments", { body, key: "card-timeout" });
    sg.state.timeout = false;
    expect(first.status).toBe(201);
    expect(first.body.instruction).toEqual({ kind: "card_processing" });
    const attempt = await w.db.selectFrom("attempts").selectAll().where("payment_id", "=", first.body.payment_id).executeTakeFirstOrThrow();
    expect(attempt).toMatchObject({ status: "pending", provider_txn_id: null });
    const audit = await w.db.selectFrom("audit_log").selectAll().where("object_id", "=", first.body.payment_id).where("action", "=", "payment.charge_outcome_unknown").execute();
    expect(audit).toHaveLength(1);
    const before = sg.state.calls.filter((c) => c.url.endsWith("/payment")).length;
    const again = await w.call("POST", "/v1/payments", { body, key: "card-timeout" });
    expect(again.status).toBe(200);
    expect(sg.state.calls.filter((c) => c.url.endsWith("/payment")).length).toBe(before);
    // With no gateway id there is nothing to look up, so it is never marked paid.
    w.clock.now = new Date(w.clock.now.getTime() + 10_000);
    expect((await w.call("GET", `/v1/payments/${first.body.payment_id}?refresh=true`)).body.status).toBe("pending");
    expect(JSON.stringify(await w.db.selectFrom("audit_log").selectAll().execute())).not.toContain(PAN);
  });
});
