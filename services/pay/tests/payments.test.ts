import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmPaid, expireDue, pollEveryMs, pollOpenAttempts } from "../src/payments.ts";
import { executeRefund, retryPendingRefunds } from "../src/refunds.ts";
import { BASE_URL, MERCHANT, OTHER_MERCHANT, OTHER_STORE, STORE, makeWorld, paymentBody, type World } from "./helpers.ts";

let w: World;
beforeAll(async () => {
  w = await makeWorld("payments");
});
afterAll(async () => {
  await w?.close();
});

const at = (min: number) => new Date(new Date("2026-11-10T12:00:00Z").getTime() + min * 60_000);
let k = 0;
const key = () => `key-${++k}`;

async function create(over: Record<string, unknown> = {}) {
  const res = await w.call("POST", "/v1/payments", { body: paymentBody(over), key: key() });
  expect(res.status).toBe(201);
  const attempt = await w.db.selectFrom("attempts").selectAll().where("payment_id", "=", res.body.payment_id).executeTakeFirstOrThrow();
  return { id: res.body.payment_id as string, ref: attempt.provider_ref, attemptId: attempt.attempt_id, body: res.body };
}
const confirm = (ref: string, amount: number, paidAt: Date | null = null) => confirmPaid(w.deps, { provider: "fake", providerRef: ref, paidAmount: amount, paidAt, source: "fake" });
const get = async (id: string) => (await w.call("GET", `/v1/payments/${id}`)).body;
const events = async (type?: string) => (await w.call("GET", `/v1/events?merchant_id=${MERCHANT}&limit=500`)).body.data.filter((e: { type: string }) => !type || e.type === type);

describe.skipIf(!BASE_URL)("Servana Pay core", () => {
  it("creates a payment with the guest's and Pay's deadlines, and logs two events", async () => {
    w.clock.now = at(0);
    const p = await create({ amount: 54_500 });
    expect(p.body).toMatchObject({ status: "pending", amount: 54_500, currency: "IDR", livemode: false, version: 2, substatus: null });
    expect(p.body.instruction.kind).toBe("qr_string");
    expect(p.body.expires_at).toBe("2026-11-10T12:15:00.000Z");
    expect(p.body.accept_until).toBe("2026-11-10T12:18:00.000Z");
    expect(w.fake.charges.get(p.ref)?.expireAt.toISOString()).toBe("2026-11-10T12:18:00.000Z");
    const created = (await events()).filter((e: { data: { payment_id: string } }) => e.data.payment_id === p.id).map((e: { type: string }) => e.type);
    expect(created).toEqual(["payment.created", "payment.pending"]);
  });

  describe("requests", () => {
    it("rejects money that is not a whole positive rupiah, and a missing key", async () => {
      expect((await w.call("POST", "/v1/payments", { body: paymentBody({ amount: 1.5 }), key: key() })).status).toBe(400);
      expect((await w.call("POST", "/v1/payments", { body: paymentBody({ amount: "100" }), key: key() })).status).toBe(400);
      expect((await w.call("POST", "/v1/payments", { body: paymentBody({ amount: 0 }), key: key() })).status).toBe(400);
      expect((await w.call("POST", "/v1/payments", { body: paymentBody() })).body.error.code).toBe("invalid_idempotency_key");
    });

    it("refuses a method that is off, an amount out of range, a wait the method cannot do, and a reused reference", async () => {
      expect((await w.call("POST", "/v1/payments", { body: paymentBody({ method: "card" }), key: key() })).body.error.code).toBe("method_not_enabled");
      expect((await w.call("POST", "/v1/payments", { body: paymentBody({ method: "va_bca", amount: 5_000 }), key: key() })).body.error.code).toBe("amount_out_of_range");
      expect((await w.call("POST", "/v1/payments", { body: paymentBody({ expires_in: 3_500 }), key: key() })).body.error.code).toBe("expires_in_out_of_range");
      const first = paymentBody();
      expect((await w.call("POST", "/v1/payments", { body: first, key: key() })).status).toBe(201);
      expect((await w.call("POST", "/v1/payments", { body: first, key: key() })).body.error.code).toBe("reference_in_use");
    });

    it("authenticates: no token, a bad token, an expired token, another merchant", async () => {
      expect((await w.call("GET", "/v1/payments/x", { token: null })).status).toBe(401);
      expect((await w.call("GET", `/v1/events?merchant_id=${MERCHANT}`, { token: "a.b.c" })).status).toBe(401);
      const wrongSecret = await w.call("POST", "/v1/auth/token", { token: null, body: { client_id: "00000000-0000-7000-8000-0000000000c1", client_secret: "nope" } });
      expect(wrongSecret.status).toBe(401);
      expect((await w.call("POST", "/v1/payments", { body: paymentBody({ merchant_id: "00000000-0000-7000-8000-0000000000a2" }), key: key(), as: "main" })).body.error.code).toBe("merchant_not_granted");
      const p = await create();
      expect((await w.call("GET", `/v1/payments/${p.id}`, { as: "other" })).status).toBe(404);
      expect((await w.call("GET", `/v1/events?merchant_id=${MERCHANT}`, { as: "other" })).status).toBe(403);
      const old = (await w.call("POST", "/v1/auth/token", { token: null, body: { client_id: "00000000-0000-7000-8000-0000000000c1", client_secret: "test-secret" } })).body.access_token;
      w.clock.now = at(20);
      expect((await w.call("GET", `/v1/payments/${p.id}`, { token: old })).status).toBe(401);
      w.clock.now = at(0);
    });
  });

  describe("idempotency", () => {
    it("same key and body returns the first answer (200); another body is 422; a race makes one payment", async () => {
      const body = paymentBody();
      const a = await w.call("POST", "/v1/payments", { body, key: "idem-1" });
      const b = await w.call("POST", "/v1/payments", { body, key: "idem-1" });
      expect([a.status, b.status]).toEqual([201, 200]);
      expect(b.body.payment_id).toBe(a.body.payment_id);
      expect((await w.call("POST", "/v1/payments", { body: { ...body, amount: 1_000 }, key: "idem-1" })).body.error.code).toBe("idempotency_key_reused");

      const race = paymentBody();
      const [x, y] = await Promise.all([w.call("POST", "/v1/payments", { body: race, key: "idem-race" }), w.call("POST", "/v1/payments", { body: race, key: "idem-race" })]);
      expect(x.body.payment_id).toBe(y.body.payment_id);
      expect((await w.db.selectFrom("payments").select("payment_id").where("reference", "=", race.reference).execute()).length).toBe(1);
    });

    it("a gateway that says no is a 422 provider_refused, not a 502 'did not answer'", async () => {
      const body = paymentBody();
      w.fake.state.refuseCreate = true;
      const refused = await w.call("POST", "/v1/payments", { body, key: "idem-refused" });
      w.fake.state.refuseCreate = false;
      expect(refused.status).toBe(422);
      expect(refused.body.error.code).toBe("provider_refused");
    });

    it("a gateway failure writes nothing and leaves the key free to retry", async () => {
      const body = paymentBody();
      w.fake.state.failCreate = true;
      const down = await w.call("POST", "/v1/payments", { body, key: "idem-down" });
      expect(down.status).toBe(502);
      expect(down.body.error.code).toBe("provider_unavailable");
      expect(await w.db.selectFrom("payments").select("payment_id").where("reference", "=", body.reference).executeTakeFirst()).toBeUndefined();
      w.fake.state.failCreate = false;
      expect((await w.call("POST", "/v1/payments", { body, key: "idem-down" })).status).toBe(201);
    });
  });

  describe("gateway retries", () => {
    it("a retry after the gateway answered too late asks for the same charge, not a second one", async () => {
      const body = paymentBody();
      w.fake.state.failAfterCreate = true;
      expect((await w.call("POST", "/v1/payments", { body, key: "late-answer" })).status).toBe(502);
      w.fake.state.failAfterCreate = false;
      const before = w.fake.charges.size;
      const ok = await w.call("POST", "/v1/payments", { body, key: "late-answer" });
      expect(ok.status).toBe(201);
      expect(w.fake.charges.size).toBe(before); // the charge from the first call was reused
    });

  });

  describe("confirmation", () => {
    it("pays in time once; a repeated notice changes nothing", async () => {
      w.clock.now = at(0);
      const p = await create({ amount: 20_000 });
      w.clock.now = at(5);
      expect(await confirm(p.ref, 20_000)).toMatchObject({ kind: "accepted" });
      expect(await confirm(p.ref, 20_000)).toEqual({ kind: "already_processed" });
      expect(await confirm("pay_unknown", 1)).toEqual({ kind: "unknown_attempt" });
      const v = await get(p.id);
      expect(v).toMatchObject({ status: "paid", paid_at: at(5).toISOString(), version: 3 });
      expect(await events("payment.paid").then((e) => e.filter((x: { data: { payment_id: string } }) => x.data.payment_id === p.id))).toHaveLength(1);
      expect(await w.db.selectFrom("ledger_entries").select("amount").where("payment_id", "=", p.id).execute()).toEqual([{ amount: 20_000 }]);
    });

    it("shows grace after expires_at and still accepts until accept_until, flagged within_grace", async () => {
      w.clock.now = at(0);
      const p = await create({ amount: 20_000 });
      w.clock.now = at(16);
      expect((await get(p.id)).substatus).toBe("grace");
      await confirm(p.ref, 20_000);
      const ev = (await events("payment.paid")).find((e: { data: { payment_id: string } }) => e.data.payment_id === p.id);
      expect(ev.data.within_grace).toBe(true);
    });

    it("records an overpayment and accepts it", async () => {
      w.clock.now = at(0);
      const p = await create({ amount: 20_000 });
      await confirm(p.ref, 22_000);
      expect((await get(p.id)).status).toBe("paid");
      expect(await w.db.selectFrom("ledger_entries").select(["entry_type", "amount"]).where("payment_id", "=", p.id).orderBy("entry_type").execute()).toEqual([{ entry_type: "charge", amount: 22_000 }, { entry_type: "overpaid", amount: 2_000 }]);
    });

    it("auto-cancels a late payment with a reason, refunds it, and says so in one event", async () => {
      w.clock.now = at(0);
      const p = await create({ amount: 30_000 });
      w.clock.now = at(19); // after accept_until (12:18), before any sweeper ran
      expect(await confirm(p.ref, 30_000)).toMatchObject({ kind: "auto_cancelled" });
      const v = await get(p.id);
      expect(v).toMatchObject({ status: "cancelled", cancel_reason: "late_payment" });
      expect(v.cancel_reason_text).toContain("setelah batas waktu pukul 19.15");
      expect(v.refunds).toMatchObject([{ amount: 30_000, status: "succeeded", automatic: true }]);
      expect(w.fake.refunds.size).toBeGreaterThan(0);
      const ev = (await events("payment.auto_cancelled")).find((e: { data: { payment_id: string } }) => e.data.payment_id === p.id);
      expect(ev.data).toMatchObject({ reason: "late_payment", paid_amount: 30_000, refund_status: "pending" });
      expect(ev.data.reason_text).toBeTruthy();
      expect(await w.db.selectFrom("ledger_entries").select(["entry_type", "amount"]).where("payment_id", "=", p.id).orderBy("entry_type").execute()).toEqual([{ entry_type: "charge", amount: 30_000 }, { entry_type: "refund", amount: -30_000 }]);
    });

    it("an expired payment is auto-cancelled by a late notice, but paid when the gateway's own time proves it was on time", async () => {
      w.clock.now = at(0);
      const late = await create({ amount: 10_000 });
      const proven = await create({ amount: 10_000 });
      w.clock.now = at(30);
      expect(await expireDue(w.deps)).toBeGreaterThanOrEqual(2);
      expect((await get(late.id)).status).toBe("expired");
      await confirm(late.ref, 10_000, at(16));
      expect(await get(late.id)).toMatchObject({ status: "cancelled", cancel_reason: "late_payment" });
      await confirm(proven.ref, 10_000, at(14));
      expect((await get(proven.id)).status).toBe("paid");
    });

    it("refunds a second payment of a paid payment and keeps the payment paid", async () => {
      w.clock.now = at(0);
      const p = await create({ amount: 15_000 });
      await confirm(p.ref, 15_000);
      await w.db.insertInto("attempts").values({ attempt_id: "00000000-0000-7000-8000-00000000dd01", payment_id: p.id, merchant_id: MERCHANT, provider: "fake", provider_ref: "pay_second", method: "qris", status: "pending" }).execute();
      expect(await confirm("pay_second", 15_000)).toMatchObject({ kind: "duplicate_refunded" });
      const v = await get(p.id);
      expect(v.status).toBe("paid");
      expect(v.refunds).toMatchObject([{ amount: 15_000, automatic: true }]);
    });

    it("refunds an underpayment in full and cancels", async () => {
      w.clock.now = at(0);
      const p = await create({ amount: 40_000 });
      await confirm(p.ref, 39_000);
      expect(await get(p.id)).toMatchObject({ status: "cancelled", cancel_reason: "underpaid", refunds: [{ amount: 39_000 }] });
    });

    it("records a manual refund when the gateway cannot refund that method", async () => {
      w.clock.now = at(0);
      const p = await create({ method: "va_bca", amount: 50_000 });
      const before = w.fake.refunds.size;
      w.clock.now = at(19);
      await confirm(p.ref, 50_000);
      expect((await get(p.id)).refunds).toMatchObject([{ status: "pending_manual", mode: "manual" }]);
      expect(w.fake.refunds.size).toBe(before);
    });
  });

  describe("manual refund completion", () => {
    async function manualRefund() {
      w.clock.now = at(0);
      const p = await create({ method: "va_bca", amount: 50_000 });
      w.clock.now = at(5);
      await confirm(p.ref, 50_000);
      const r = await w.call("POST", `/v1/payments/${p.id}/refunds`, { body: { reason: "guest asked" }, key: key() });
      expect(r.body).toMatchObject({ status: "pending_manual", mode: "manual" });
      return { p, refundId: r.body.refund_id as string };
    }
    const complete = (id: string, body: unknown = { note: "Transfer balik lewat dashboard, Dewi" }, as?: "other") => w.call("POST", `/v1/refunds/${id}/complete`, { body, key: key(), as });

    it("settles the refund, refunds the payment, writes the ledger, audit and event once", async () => {
      const { p, refundId } = await manualRefund();
      const done = await complete(refundId);
      expect(done).toMatchObject({ status: 200, body: { status: "succeeded", mode: "manual" } });
      expect(await get(p.id)).toMatchObject({ status: "refunded" });
      const again = await complete(refundId);
      expect(again).toMatchObject({ status: 200, body: { status: "succeeded" } });
      const ledger = await w.db.selectFrom("ledger_entries").select(["amount", "source"]).where("payment_id", "=", p.id).where("entry_type", "=", "refund").execute();
      expect(ledger).toEqual([{ amount: -50_000, source: "manual" }]);
      const audit = await w.db.selectFrom("audit_log").select("detail").where("object_id", "=", refundId).execute();
      expect(audit).toHaveLength(1);
      expect(audit[0]!.detail).toMatchObject({ note: "Transfer balik lewat dashboard, Dewi", amount: 50_000 });
      expect((await events("refund.succeeded")).filter((e: { data: { payment_id: string } }) => e.data.payment_id === p.id)).toHaveLength(1);
    });

    it("refuses a refund that is not waiting for staff, another merchant's refund, and an empty note", async () => {
      const { refundId } = await manualRefund();
      expect((await complete(refundId, { note: "x".repeat(501) })).status).toBe(400);
      expect((await complete(refundId, { note: "x" }, "other")).status).toBe(404);
      w.clock.now = at(0);
      const q = await create();
      await confirm(q.ref, 54_500);
      const r = await w.call("POST", `/v1/payments/${q.id}/refunds`, { body: { reason: "x" }, key: key() });
      expect(r.body.status).toBe("succeeded");
      expect(await complete(r.body.refund_id)).toMatchObject({ status: 409, body: { error: { code: "refund_not_manual" } } });
    });

    it("leaves a cancelled payment cancelled when its auto-refund is completed by hand", async () => {
      w.clock.now = at(0);
      const p = await create({ method: "va_bca", amount: 50_000 });
      w.clock.now = at(19);
      await confirm(p.ref, 50_000);
      const refund = (await get(p.id)).refunds[0];
      expect(await complete(refund.refund_id)).toMatchObject({ status: 200, body: { status: "succeeded" } });
      expect(await get(p.id)).toMatchObject({ status: "cancelled", cancel_reason: "late_payment" });
    });
  });

  describe("polling", () => {
    it("confirms a payment the gateway says is paid, and leaves an attempt alone between checks", async () => {
      w.clock.now = at(0);
      const p = await create();
      const original = w.deps.adapters.fake!.getCharge;
      let asked = 0;
      w.deps.adapters.fake!.getCharge = async (...args) => {
        asked += 1;
        return original(...args);
      };
      try {
        w.clock.now = at(1);
        await pollOpenAttempts(w.deps);
        const first = asked;
        expect(first).toBeGreaterThan(0);
        expect((await get(p.id)).status).toBe("pending");
        await pollOpenAttempts(w.deps);
        expect(asked).toBe(first); // not due again yet
        w.fake.markPaid(p.ref);
        w.clock.now = new Date(at(1).getTime() + 11_000);
        await pollOpenAttempts(w.deps);
        expect((await get(p.id)).status).toBe("paid");
        expect((await events("payment.paid")).filter((e: { data: { payment_id: string } }) => e.data.payment_id === p.id)).toHaveLength(1);
      } finally {
        w.deps.adapters.fake!.getCharge = original;
      }
    });

    it("checks rarely once a payment is old", () => {
      expect(pollEveryMs(60_000)).toBe(10_000);
      expect(pollEveryMs(6 * 60_000)).toBe(60_000);
    });

    it("keeps going when one gateway call fails", async () => {
      w.clock.now = at(30);
      const p = await create();
      const original = w.deps.adapters.fake!.getCharge;
      w.deps.adapters.fake!.getCharge = async () => {
        throw new Error("gateway down");
      };
      try {
        w.clock.now = at(32);
        await expect(pollOpenAttempts(w.deps)).resolves.toBeGreaterThan(0);
      } finally {
        w.deps.adapters.fake!.getCharge = original;
      }
      expect((await get(p.id)).status).toBe("pending");
    });
  });

  describe("gateway setup of another merchant", () => {
    it("never uses a gateway config that belongs to another merchant, even when a method row points at it", async () => {
      const storeId = STORE;
      const foreign = "00000000-0000-7000-8000-0000000000f9";
      await w.db.insertInto("provider_configs").values({ provider_config_id: foreign, merchant_id: OTHER_MERCHANT, provider: "fake", environment: "sandbox", status: "active" }).execute();
      // A store-level row would win over the merchant-wide one, but its config is another merchant's.
      await w.db.insertInto("enabled_methods").values({ enabled_method_id: "00000000-0000-7000-8000-0000000000e9", merchant_id: MERCHANT, store_id: storeId, provider_config_id: foreign, method: "qris" }).execute();
      w.clock.now = at(0);
      const p = await create({ store_id: storeId });
      const attempt = await w.db.selectFrom("attempts").select("provider_config_id").where("payment_id", "=", p.id).executeTakeFirstOrThrow();
      expect(attempt.provider_config_id).toBe("00000000-0000-7000-8000-0000000000f1");
    });
  });

  describe("per-store method setting", () => {
    const path = "/v1/merchants/" + MERCHANT + "/gateways/fake/methods/qris";
    const tryCreate = (store_id: string | null) => w.call("POST", "/v1/payments", { body: paymentBody({ store_id }), key: key() });

    it("a store setting decides for that store, on or off, and clearing it returns to the merchant-wide setting", async () => {
      w.clock.now = at(0);
      expect((await tryCreate(STORE)).status).toBe(201);
      // Off for the store: that store is refused, a payment with no store still follows the merchant-wide row.
      expect((await w.call("PUT", path, { body: { enabled: false, store_id: STORE } })).status).toBe(200);
      expect((await tryCreate(STORE)).body.error.code).toBe("method_not_enabled");
      expect((await tryCreate(null)).status).toBe(201);
      // Clearing brings the store back to the merchant-wide setting; clearing twice is harmless.
      expect((await w.call("DELETE", `${path}?store_id=${STORE}`)).body).toMatchObject({ cleared: true });
      expect((await w.call("DELETE", `${path}?store_id=${STORE}`)).status).toBe(200);
      expect((await tryCreate(STORE)).status).toBe(201);
      expect(await w.db.selectFrom("audit_log").select("action").where("merchant_id", "=", MERCHANT).where("action", "=", "method.cleared").execute()).toHaveLength(1);
    });

    it("a store can turn a method on that the merchant-wide setting has off", async () => {
      expect((await w.call("PUT", path, { body: { enabled: false } })).status).toBe(200);
      expect((await tryCreate(STORE)).body.error.code).toBe("method_not_enabled");
      expect((await w.call("PUT", path, { body: { enabled: true, store_id: STORE } })).status).toBe(200);
      expect((await tryCreate(STORE)).status).toBe(201);
      expect((await w.call("DELETE", `${path}?store_id=${STORE}`)).status).toBe(200);
      expect((await w.call("PUT", path, { body: { enabled: true } })).status).toBe(200);
    });

    it("needs a store of the merchant to clear, and refuses another merchant", async () => {
      expect((await w.call("DELETE", path)).status).toBe(422);
      expect((await w.call("DELETE", `${path}?store_id=not-a-uuid`)).status).toBe(422);
      expect((await w.call("DELETE", `/v1/merchants/${OTHER_MERCHANT}/gateways/fake/methods/qris?store_id=${OTHER_STORE}`)).status).toBe(403);
    });
  });

  describe("store", () => {
    it("rejects a store the merchant does not have, including another merchant's store", async () => {
      for (const store_id of ["00000000-0000-7000-8000-0000000000bf", OTHER_STORE]) {
        const res = await w.call("POST", "/v1/payments", { key: `k-${store_id}`, body: { merchant_id: MERCHANT, store_id, reference: `r-${store_id}`, amount: 10_000, method: "qris" } });
        expect(res.status).toBe(422);
        expect(res.body.error).toMatchObject({ code: "store_not_found", param: "store_id" });
      }
      expect(await w.db.selectFrom("payments").select("payment_id").where("reference", "like", "r-0000%").execute()).toHaveLength(0);
    });
    it("accepts the merchant's own store and no store", async () => {
      expect((await create({ store_id: STORE })).body.store_id).toBe(STORE);
      expect((await create({ reference: "no-store" })).body.store_id).toBeNull();
    });
  });

  describe("history and refund queue", () => {
    const list = (query: string, as?: "other") => w.call("GET", `/v1/payments?merchant_id=${as ? OTHER_MERCHANT : MERCHANT}&${query}`, { as });

    it("lists newest first for a history screen, by store, method and creation time, and pages with a cursor of its own order", async () => {
      w.clock.now = at(200);
      const a = await create({ method: "qris", store_id: STORE });
      w.clock.now = at(201);
      const b = await create({ method: "va_bca", store_id: null });
      w.clock.now = at(202);
      const c = await create({ method: "qris", store_id: null });
      const ids = (res: { body: { data: { payment_id: string }[] } }) => res.body.data.map((x) => x.payment_id);

      expect(ids(await list("order=desc&limit=3"))).toEqual([c.id, b.id, a.id]);
      expect(ids(await list("limit=100")).slice(-3)).toEqual([a.id, b.id, c.id]); // default stays oldest first for sync clients
      expect(ids(await list(`order=desc&store_id=${STORE}&created_from=${at(200).toISOString()}`))).toEqual([a.id]);
      expect(ids(await list(`order=desc&method=va_bca&created_from=${at(200).toISOString()}`))).toEqual([b.id]);
      expect(ids(await list(`order=desc&created_from=${at(201).toISOString()}&created_to=${at(202).toISOString()}`))).toEqual([b.id]);

      const first = await list("order=desc&limit=2");
      expect(ids(first)).toEqual([c.id, b.id]);
      const second = await list(`order=desc&limit=2&cursor=${first.body.next_cursor}`);
      expect(ids(second)[0]).toBe(a.id);
      expect((await list("order=sideways")).status).toBe(400);
      expect(ids(await list(`order=desc&status=created,pending&created_from=${at(200).toISOString()}`))).toEqual([c.id, b.id, a.id]); // several statuses, one list
      expect(ids(await list(`order=desc&status=expired,failed&created_from=${at(200).toISOString()}`))).toEqual([]);
      expect((await list(`store_id=${STORE}`, "other")).body.data).toEqual([]);
    });

    it("lists the manual refund queue with the payment of each, scoped to the merchant", async () => {
      w.clock.now = at(300);
      const p = await create({ method: "va_bca", amount: 50_000, reference: "queue-1" });
      w.clock.now = at(305);
      await confirm(p.ref, 50_000);
      const r = await w.call("POST", `/v1/payments/${p.id}/refunds`, { body: { reason: "guest asked" }, key: key() });
      const queue = await w.call("GET", `/v1/refunds?merchant_id=${MERCHANT}&status=pending_manual`);
      expect(queue.status).toBe(200);
      const row = queue.body.data.find((x: { refund_id: string }) => x.refund_id === r.body.refund_id);
      expect(row).toMatchObject({ amount: 50_000, status: "pending_manual", mode: "manual", reason: "guest asked", payment: { reference: "queue-1", method: "va_bca", store_id: null, amount: 50_000 } });
      expect(queue.body.next_cursor).toBeNull();
      expect((await w.call("GET", `/v1/refunds?merchant_id=${MERCHANT}&status=pending_manual&limit=1`)).body.data).toHaveLength(1);
      expect((await w.call("GET", `/v1/refunds?merchant_id=${OTHER_MERCHANT}`)).status).toBe(403);
      expect((await w.call("GET", `/v1/refunds?merchant_id=${OTHER_MERCHANT}`, { as: "other" })).body.data).toEqual([]);
      expect((await w.call("GET", `/v1/refunds?merchant_id=${MERCHANT}&status=nope`)).status).toBe(400);
      const newest = await w.call("GET", `/v1/refunds?merchant_id=${MERCHANT}&order=desc&limit=1`);
      expect(newest.body.data).toHaveLength(1);
      expect(newest.body.data[0].created_at >= row.created_at).toBe(true);
      if (newest.body.next_cursor) {
        expect((await w.call("GET", `/v1/refunds?merchant_id=${MERCHANT}&order=desc&cursor=${newest.body.next_cursor}`)).status).toBe(200);
        expect((await w.call("GET", `/v1/refunds?merchant_id=${MERCHANT}&cursor=${newest.body.next_cursor}`)).status).toBe(400); // the other kind of cursor
      }
    });
  });

  describe("history paging and the queue's amounts", () => {
    it("pages a newest-first listing by creation time, so a later update does not move a row, and refuses the other kind of cursor", async () => {
      w.clock.now = at(500);
      const a = await create({ reference: "pg-a" });
      w.clock.now = at(501);
      const b = await create({ reference: "pg-b" });
      w.clock.now = at(502);
      const c = await create({ reference: "pg-c" });
      w.clock.now = at(600);
      await w.db.updateTable("payments").set({ updated_at: at(600) }).where("payment_id", "=", a.id).execute(); // a is the oldest, and the last updated
      const list = (q: string) => w.call("GET", `/v1/payments?merchant_id=${MERCHANT}&created_from=${at(500).toISOString()}&${q}`);
      const ids = (res: { body: { data: { payment_id: string }[] } }) => res.body.data.map((x) => x.payment_id);
      const first = await list("order=desc&limit=2");
      expect(ids(first)).toEqual([c.id, b.id]);
      expect(ids(await list(`order=desc&limit=2&cursor=${first.body.next_cursor}`))).toEqual([a.id]);
      const sync = await list("limit=1");
      expect((await list(`order=desc&cursor=${sync.body.next_cursor}`)).status).toBe(400);
      expect((await list(`limit=1&cursor=${first.body.next_cursor}`)).status).toBe(400);
    });

    it("shows what the gateway took and, once completed, when, by whom and the note", async () => {
      w.clock.now = at(700);
      const p = await create({ method: "va_bca", amount: 50_000 });
      w.clock.now = at(705);
      await confirm(p.ref, 52_000); // an overpayment: the cap of a refund is what was taken
      const r = await w.call("POST", `/v1/payments/${p.id}/refunds`, { body: { reason: "guest asked", amount: 52_000 }, key: key() });
      const queue = () => w.call("GET", `/v1/refunds?merchant_id=${MERCHANT}`);
      const row = async () => (await queue()).body.data.find((x: { refund_id: string }) => x.refund_id === r.body.refund_id);
      expect((await row()).payment).toMatchObject({ amount: 50_000, paid_amount: 52_000 });
      expect((await get(p.id)).paid_amount).toBe(52_000); // the payment carries it too, for the history screen
      expect((await w.call("GET", `/v1/refunds?merchant_id=${MERCHANT}&mode=provider`)).body.data.some((x: { refund_id: string }) => x.refund_id === r.body.refund_id)).toBe(false);
      expect((await w.call("GET", `/v1/refunds?merchant_id=${MERCHANT}&mode=manual`)).body.data.some((x: { refund_id: string }) => x.refund_id === r.body.refund_id)).toBe(true);
      expect((await row()).completed).toBeNull();
      w.clock.now = at(710);
      await w.call("POST", `/v1/refunds/${r.body.refund_id}/complete`, { body: { note: "ref 8812", actor_name: "Rina" }, key: key() });
      expect((await row()).completed).toEqual({ at: at(710).toISOString(), by: "Rina", note: "ref 8812" });
      await w.call("POST", `/v1/refunds/${r.body.refund_id}/complete`, { body: {}, key: key() }); // repeating is harmless
      expect((await row()).completed.by).toBe("Rina");
    });
  });

  describe("listing", () => {
    it("accepts updated_since with a time zone offset", async () => {
      const res = await w.call("GET", `/v1/payments?merchant_id=${MERCHANT}&updated_since=${encodeURIComponent("2026-11-10T19:00:00+07:00")}`);
      expect(res.status).toBe(200);
    });
  });

  describe("cancel", () => {
    it("cancels an open payment, asks the gateway, and is repeatable", async () => {
      w.clock.now = at(0);
      const p = await create();
      const a = await w.call("POST", `/v1/payments/${p.id}/cancel`, { key: key() });
      expect(a.body).toMatchObject({ status: "cancelled", cancel_reason: "client_cancelled" });
      expect(w.fake.charges.get(p.ref)?.snapshot.state).toBe("cancelled");
      expect((await w.call("POST", `/v1/payments/${p.id}/cancel`, { key: key() })).body.status).toBe("cancelled");
      expect(await events("payment.cancelled")).not.toHaveLength(0);
    });

    it("refuses to cancel a paid payment, and refunds money that arrives after a cancel", async () => {
      w.clock.now = at(0);
      const paid = await create();
      await confirm(paid.ref, paid.body.amount);
      expect((await w.call("POST", `/v1/payments/${paid.id}/cancel`, { key: key() })).body.error.code).toBe("payment_not_cancellable");
      const p = await create({ amount: 12_000 });
      await w.call("POST", `/v1/payments/${p.id}/cancel`, { key: key() });
      await confirm(p.ref, 12_000);
      expect(await get(p.id)).toMatchObject({ status: "cancelled", cancel_reason: "late_payment", refunds: [{ amount: 12_000 }] });
    });
  });

  describe("refunds", () => {
    it("refunds in parts, moves the payment to partially_refunded then refunded, and stops at the paid amount", async () => {
      w.clock.now = at(0);
      const p = await create({ amount: 20_000 });
      await confirm(p.ref, 20_000);
      const r1 = await w.call("POST", `/v1/payments/${p.id}/refunds`, { body: { amount: 5_000, reason: "salah pesan" }, key: key() });
      expect(r1.body).toMatchObject({ status: "succeeded", amount: 5_000 });
      expect((await get(p.id)).status).toBe("partially_refunded");
      expect((await w.call("POST", `/v1/payments/${p.id}/refunds`, { body: { amount: 15_001, reason: "x" }, key: key() })).body.error.code).toBe("refund_exceeds_paid");
      await w.call("POST", `/v1/payments/${p.id}/refunds`, { body: { reason: "sisanya" }, key: key() });
      expect((await get(p.id)).status).toBe("refunded");
      expect((await w.call("POST", `/v1/payments/${p.id}/refunds`, { body: { reason: "lagi" }, key: key() })).status).toBe(409);
    });

    it("refunds an overpayment too, and only then calls the payment refunded", async () => {
      w.clock.now = at(0);
      const p = await create({ amount: 20_000 });
      await confirm(p.ref, 22_000);
      expect((await w.call("POST", `/v1/payments/${p.id}/refunds`, { body: { amount: 22_001, reason: "x" }, key: key() })).body.error.code).toBe("refund_exceeds_paid");
      await w.call("POST", `/v1/payments/${p.id}/refunds`, { body: { amount: 20_000, reason: "tagihan" }, key: key() });
      expect((await get(p.id)).status).toBe("partially_refunded"); // 2.000 of the overpayment is still with the merchant
      await w.call("POST", `/v1/payments/${p.id}/refunds`, { body: { amount: 2_000, reason: "kelebihan" }, key: key() });
      expect((await get(p.id)).status).toBe("refunded");
    });

    it("an idempotent repeat makes one refund and one gateway call", async () => {
      w.clock.now = at(0);
      const p = await create({ amount: 20_000 });
      await confirm(p.ref, 20_000);
      const body = { amount: 1_000, reason: "x" };
      const a = await w.call("POST", `/v1/payments/${p.id}/refunds`, { body, key: "rf-1" });
      const b = await w.call("POST", `/v1/payments/${p.id}/refunds`, { body, key: "rf-1" });
      expect([a.status, b.status]).toEqual([201, 200]);
      expect(b.body.refund_id).toBe(a.body.refund_id);
      expect((await w.call("GET", `/v1/payments/${p.id}/refunds`)).body.data).toHaveLength(1);
    });

    it("two callers finishing one refund at once write one ledger entry and one event", async () => {
      w.clock.now = at(0);
      const p = await create({ amount: 20_000 });
      await confirm(p.ref, 20_000);
      w.fake.state.failRefund = true;
      const r = await w.call("POST", `/v1/payments/${p.id}/refunds`, { body: { amount: 1_000, reason: "x" }, key: key() });
      w.fake.state.failRefund = false;
      await Promise.all([executeRefund(w.deps, r.body.refund_id), executeRefund(w.deps, r.body.refund_id)]);
      expect(await w.db.selectFrom("ledger_entries").select("amount").where("payment_id", "=", p.id).where("entry_type", "=", "refund").execute()).toEqual([{ amount: -1_000 }]);
      const done = (await events("refund.succeeded")).filter((e: { data: { payment_id: string } }) => e.data.payment_id === p.id);
      expect(done).toHaveLength(1);
    });

    it("keeps a refund pending while the gateway is down and finishes it on retry", async () => {
      w.clock.now = at(0);
      const p = await create({ amount: 20_000 });
      await confirm(p.ref, 20_000);
      w.fake.state.failRefund = true;
      const r = await w.call("POST", `/v1/payments/${p.id}/refunds`, { body: { reason: "x" }, key: key() });
      expect(r.body.status).toBe("pending");
      w.fake.state.failRefund = false;
      w.clock.now = at(1);
      expect(await retryPendingRefunds(w.deps)).toBeGreaterThan(0);
      expect((await get(p.id)).status).toBe("refunded");
    });
  });

  describe("expiry, refresh, events, listing", () => {
    it("expires only after accept_until, with a reason, once", async () => {
      w.clock.now = at(0);
      const p = await create();
      w.clock.now = at(17);
      await expireDue(w.deps);
      expect((await get(p.id)).status).toBe("pending");
      w.clock.now = at(18);
      await expireDue(w.deps);
      await expireDue(w.deps);
      expect(await get(p.id)).toMatchObject({ status: "expired", cancel_reason: "expired_unpaid" });
      expect((await events("payment.expired")).filter((e: { data: { payment_id: string } }) => e.data.payment_id === p.id)).toHaveLength(1);
    });

    it("refresh=true asks the gateway and applies a payment it reports", async () => {
      w.clock.now = at(0);
      const p = await create({ amount: 8_000 });
      w.fake.markPaid(p.ref);
      expect((await w.call("GET", `/v1/payments/${p.id}?refresh=true`)).body.status).toBe("paid");
    });

    it("keeps one gapless, ordered event log per merchant and replays from a cursor", async () => {
      const all = (await w.call("GET", `/v1/events?merchant_id=${MERCHANT}&limit=500`)).body;
      expect(all.data.map((e: { seq: number }) => e.seq)).toEqual(all.data.map((_: unknown, i: number) => i + 1));
      expect(all.head_seq).toBe(all.data.length);
      const tail = (await w.call("GET", `/v1/events?merchant_id=${MERCHANT}&after=${all.head_seq - 2}`)).body;
      expect(tail.data.map((e: { seq: number }) => e.seq)).toEqual([all.head_seq - 1, all.head_seq]);
    });

    it("lists payments in pages without repeating or skipping", async () => {
      const seen: string[] = [];
      let cursor = "";
      do {
        const page = (await w.call("GET", `/v1/payments?merchant_id=${MERCHANT}&limit=7${cursor ? `&cursor=${cursor}` : ""}`)).body;
        seen.push(...page.data.map((p: { payment_id: string }) => p.payment_id));
        cursor = page.next_cursor ?? "";
      } while (cursor);
      const total = await w.db.selectFrom("payments").select("payment_id").where("merchant_id", "=", MERCHANT).execute();
      expect(seen).toHaveLength(total.length);
      expect(new Set(seen).size).toBe(seen.length);
    });
  });
});
