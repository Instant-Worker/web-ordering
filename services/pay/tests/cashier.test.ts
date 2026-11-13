import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pollOpenAttempts } from "../src/payments.ts";
import { BASE_URL, MERCHANT, makeWorld, paymentBody, type World } from "./helpers.ts";

let w: World;
beforeAll(async () => {
  w = await makeWorld("cashier");
});
afterAll(async () => {
  await w?.close();
});

let k = 0;
const key = () => `cashier-${++k}`;
const create = async (over: Record<string, unknown> = {}) => {
  const res = await w.call("POST", "/v1/payments", { body: paymentBody({ method: "cashier", amount: 87_000, expires_in: 3600, ...over }), key: key() });
  expect(res.status).toBe(201);
  return res.body as { payment_id: string; status: string; livemode: boolean; instruction: { kind: string } };
};
const confirm = (id: string, body: Record<string, unknown>, k2 = key()) => w.call("POST", `/v1/payments/${id}/confirm-cashier`, { body, key: k2 });
const events = async () => (await w.call("GET", `/v1/events?merchant_id=${MERCHANT}&limit=500`)).body.data as { type: string; data: { payment_id: string } }[];

describe.skipIf(!BASE_URL)("cashier payments (PAY-09)", () => {
  it("creates a cashier payment without any gateway setup", async () => {
    const p = await create();
    expect(p).toMatchObject({ status: "pending", instruction: { kind: "cashier" } });
  });

  it("is live exactly when the deployment is live, with or without a live gateway config", async () => {
    expect((await create()).livemode).toBe(false);
    w.deps.mode = "live";
    try {
      expect((await create()).livemode).toBe(true);
    } finally {
      w.deps.mode = undefined;
    }
  });

  it("is paid only by confirm-cashier, with the exact amount, and logs who confirmed", async () => {
    const p = await create();
    const done = await confirm(p.payment_id, { amount: 87_000, confirmed_by: "Rina" });
    expect(done.status).toBe(200);
    expect(done.body.status).toBe("paid");
    expect((await events()).filter((e) => e.data.payment_id === p.payment_id).map((e) => e.type)).toContain("payment.paid");
    const audit = await w.db.selectFrom("audit_log").selectAll().where("object_id", "=", p.payment_id).execute();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: "payment.cashier_confirmed", detail: { amount: 87_000, confirmed_by: "Rina" } });
  });

  it("refuses a mistyped amount and records nothing", async () => {
    const p = await create();
    const res = await confirm(p.payment_id, { amount: 78_000 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("amount_mismatch");
    expect((await w.call("GET", `/v1/payments/${p.payment_id}`)).body.status).toBe("pending");
    expect(await w.db.selectFrom("ledger_entries").select("ledger_entry_id").where("payment_id", "=", p.payment_id).execute()).toHaveLength(0);
  });

  it("records one payment when two cashiers confirm, or one retries", async () => {
    const p = await create();
    const first = await confirm(p.payment_id, { amount: 87_000 }, "same-key");
    const retry = await confirm(p.payment_id, { amount: 87_000 }, "same-key");
    const second = await confirm(p.payment_id, { amount: 87_000 }, "other-key");
    expect([first.body.status, retry.status, second.body.status]).toEqual(["paid", 200, "paid"]);
    const ledger = await w.db.selectFrom("ledger_entries").select("ledger_entry_id").where("payment_id", "=", p.payment_id).execute();
    expect(ledger).toHaveLength(1);
    expect((await events()).filter((e) => e.data.payment_id === p.payment_id && e.type === "payment.paid")).toHaveLength(1);
  });

  it("refuses a gateway payment and a cancelled cashier payment", async () => {
    const qris = await w.call("POST", "/v1/payments", { body: paymentBody(), key: key() });
    expect((await confirm(qris.body.payment_id, { amount: 54_500 })).body.error.code).toBe("not_cashier_payment");
    const p = await create();
    await w.call("POST", `/v1/payments/${p.payment_id}/cancel`, { key: key() });
    expect((await confirm(p.payment_id, { amount: 87_000 })).body.error.code).toBe("payment_not_confirmable");
  });

  it("does not let another merchant's client confirm", async () => {
    const p = await create();
    expect((await w.call("POST", `/v1/payments/${p.payment_id}/confirm-cashier`, { body: { amount: 87_000 }, key: key(), as: "other" })).status).toBe(404);
  });

  it("never asks a gateway about a cashier attempt", async () => {
    await create();
    const open = await w.db.selectFrom("attempts").select("provider").where("status", "=", "pending").execute();
    expect(open.some((a) => a.provider === "cashier")).toBe(true);
    // Only the gateway attempts (the QRIS one left open above) are asked about.
    expect(await pollOpenAttempts(w.deps)).toBe(open.filter((a) => a.provider !== "cashier").length);
  });

  it("makes a refund of a cashier payment manual", async () => {
    const p = await create();
    await confirm(p.payment_id, { amount: 87_000 });
    const refund = await w.call("POST", `/v1/payments/${p.payment_id}/refunds`, { body: { reason: "salah pesan" }, key: key() });
    expect(refund.body).toMatchObject({ status: "pending_manual", amount: 87_000 });
  });
});
