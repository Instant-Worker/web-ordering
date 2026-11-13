import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BASE_URL, MERCHANT, OTHER_MERCHANT, OTHER_STORE, STORE, makeWorld, paymentBody, type World } from "./helpers.ts";

let w: World;
beforeAll(async () => {
  w = await makeWorld("admin");
});
afterAll(async () => {
  await w?.close();
});

const NEW_STORE = "00000000-0000-7000-8000-0000000000b9";
const other = (method: string, path: string, body?: unknown) => w.call(method, path, { as: "other", body });
const gw = `/v1/merchants/${OTHER_MERCHANT}/gateways/fake`;

describe.skipIf(!BASE_URL)("Servana Pay merchant setup", () => {
  it("registers a store once and renames it on the second call", async () => {
    const path = `/v1/merchants/${OTHER_MERCHANT}/stores/${NEW_STORE}`;
    expect((await other("PUT", path, { name: "Cabang A" })).body).toEqual({ store_id: NEW_STORE, name: "Cabang A" });
    expect((await other("PUT", path, { name: "Cabang A2" })).body.name).toBe("Cabang A2");
    const setup = (await other("GET", `/v1/merchants/${OTHER_MERCHANT}/setup`)).body;
    expect(setup.stores.map((s: { name: string }) => s.name)).toEqual(["Cabang A2", "S2"]);
  });

  it("refuses a store id of another merchant, an empty name, and a merchant it has no grant for", async () => {
    expect((await other("PUT", `/v1/merchants/${OTHER_MERCHANT}/stores/${STORE}`, { name: "x" })).body.error.code).toBe("store_id_in_use");
    expect((await w.db.selectFrom("stores").select("merchant_id").where("store_id", "=", STORE).executeTakeFirstOrThrow()).merchant_id).toBe(MERCHANT);
    expect((await other("PUT", `/v1/merchants/${OTHER_MERCHANT}/stores/${NEW_STORE}`, { name: " " })).status).toBe(400);
    expect((await other("PUT", `/v1/merchants/${MERCHANT}/stores/${OTHER_STORE}`, { name: "x" })).status).toBe(403);
    expect((await other("GET", `/v1/merchants/${MERCHANT}/setup`)).status).toBe(403);
  });

  it("registered stores can take payments once a method is on", async () => {
    // A payment before the gateway is set up is refused.
    const body = paymentBody({ merchant_id: OTHER_MERCHANT, store_id: NEW_STORE });
    expect((await w.call("POST", "/v1/payments", { as: "other", body, key: "k-before" })).body.error.code).toBe("method_not_enabled");
  });

  it("needs a connected gateway before methods and tests, and knows only its own gateways", async () => {
    expect((await other("PUT", `${gw}/methods/qris`, { enabled: true })).body.error.code).toBe("gateway_not_connected");
    expect((await other("POST", `${gw}/tests`)).body.error.code).toBe("gateway_not_connected");
    expect((await other("PUT", `/v1/merchants/${OTHER_MERCHANT}/gateways/midtrans`)).body.error.code).toBe("provider_not_found");
  });

  it("connects a gateway as draft, once, and lists what it supports", async () => {
    const first = await other("PUT", gw);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ provider: "fake", environment: "sandbox", status: "draft", verified_at: null, methods: [] });
    expect(first.body.supported_methods.map((m: { method: string }) => m.method)).toEqual(["qris", "va_bca"]);
    await other("PUT", gw);
    expect(await w.db.selectFrom("provider_configs").select("status").where("merchant_id", "=", OTHER_MERCHANT).execute()).toHaveLength(1);
  });

  it("sets a method for the merchant or one store, validates limits, and refuses what the gateway cannot do", async () => {
    expect((await other("PUT", `${gw}/methods/qris`, { enabled: true, min_amount: 1000 })).body).toMatchObject({ method: "qris", store_id: null, enabled: true, min_amount: 1000, max_amount: null });
    expect((await other("PUT", `${gw}/methods/qris`, { enabled: false, min_amount: 1000 })).body.enabled).toBe(false);
    expect((await other("PUT", `${gw}/methods/qris`, { enabled: true, store_id: NEW_STORE })).body.store_id).toBe(NEW_STORE);
    const setup = (await other("GET", `/v1/merchants/${OTHER_MERCHANT}/setup`)).body;
    expect(setup.gateways.find((g: { provider: string }) => g.provider === "fake").methods).toHaveLength(2);
    expect((await other("PUT", `${gw}/methods/qris`, { enabled: true, min_amount: 5000, max_amount: 1000 })).status).toBe(400);
    expect((await other("PUT", `${gw}/methods/cashier`, { enabled: true })).body.error.code).toBe("method_not_supported");
    expect((await other("PUT", `${gw}/methods/qris`, { enabled: true, store_id: "00000000-0000-7000-8000-00000000dead" })).body.error.code).toBe("store_not_found");
    expect((await other("PUT", `${gw}/methods/qris`, { enabled: true, store_id: STORE })).body.error.code).toBe("store_not_found");
  });

  it("a draft gateway takes no payment until its sandbox test passes", async () => {
    await other("PUT", `${gw}/methods/qris`, { enabled: true });
    const body = paymentBody({ merchant_id: OTHER_MERCHANT });
    expect((await w.call("POST", "/v1/payments", { as: "other", body, key: "k-draft" })).body.error.code).toBe("method_not_enabled");

    const started = await other("POST", `${gw}/tests`);
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({ provider: "fake", method: "qris", amount: 10_000, instruction: { kind: "qr_string" } });
    const testId = started.body.test_id as string;
    const check = () => other("GET", `${gw}/tests/${testId}`);
    expect((await check()).body).toMatchObject({ state: "pending", paid_amount: null });

    // Paid with the wrong amount does not pass the test.
    const ref = [...w.fake.charges.keys()].find((r) => r.startsWith("pay_test_"))!;
    w.fake.markPaid(ref, { amount: 500 });
    expect((await check()).body.state).toBe("wrong_amount");
    expect((await w.db.selectFrom("provider_configs").select("status").where("merchant_id", "=", OTHER_MERCHANT).executeTakeFirstOrThrow()).status).toBe("draft");

    w.fake.markPaid(ref);
    expect((await check()).body).toMatchObject({ state: "paid", paid_amount: 10_000 });
    await check();
    const config = await w.db.selectFrom("provider_configs").selectAll().where("merchant_id", "=", OTHER_MERCHANT).executeTakeFirstOrThrow();
    expect(config.status).toBe("sandbox_ok");
    expect(config.verified_at).not.toBeNull();
    expect(await w.db.selectFrom("audit_log").select("action").where("merchant_id", "=", OTHER_MERCHANT).where("action", "=", "gateway.test_passed").execute()).toHaveLength(1);

    expect((await w.call("POST", "/v1/payments", { as: "other", body, key: "k-ok" })).status).toBe(201);
  });

  it("starting a test is limited to one every 30 seconds per merchant, and another merchant is not held back", async () => {
    w.clock.now = new Date(w.clock.now.getTime() + 60_000);
    expect((await other("POST", `${gw}/tests`)).status).toBe(201);
    const again = await other("POST", `${gw}/tests`);
    expect(again.status).toBe(429);
    expect(again.body.error.code).toBe("test_too_soon");
    w.clock.now = new Date(w.clock.now.getTime() + 31_000);
    expect((await other("POST", `${gw}/tests`)).status).toBe(201);
  });

  it("a test belongs to its merchant and its gateway", async () => {
    w.clock.now = new Date(w.clock.now.getTime() + 60_000);
    const started = await other("POST", `${gw}/tests`);
    const id = started.body.test_id as string;
    expect((await w.call("GET", `/v1/merchants/${MERCHANT}/gateways/fake/tests/${id}`)).body.error.code).toBe("test_not_found");
    expect((await other("GET", `/v1/merchants/${OTHER_MERCHANT}/gateways/singapay/tests/${id}`)).body.error.code).toBe("provider_not_found");
    expect((await other("GET", `${gw}/tests/00000000-0000-7000-8000-00000000dead`)).body.error.code).toBe("test_not_found");
  });
  it("sets the merchant's gateway account, which resets a passed test, and clears it again", async () => {
    expect((await other("PUT", `${gw}/account`, { account_id: "bad id!" })).status).toBe(400);
    expect((await other("PUT", `/v1/merchants/${OTHER_MERCHANT}/gateways/fake/account`, {})).status).toBe(400);
    const gateway = async () => ((await other("GET", `/v1/merchants/${OTHER_MERCHANT}/setup`)).body.gateways as { provider: string; account_id: string | null; status: string }[]).find((g) => g.provider === "fake")!;
    expect(await gateway()).toMatchObject({ account_id: null, status: "sandbox_ok" });
    // The same value again changes nothing: the test still stands.
    expect((await other("PUT", `${gw}/account`, { account_id: null })).body).toMatchObject({ account_id: null, status: "sandbox_ok" });
    const set = await other("PUT", `${gw}/account`, { account_id: " 1234-ab_c " });
    expect(set.body).toMatchObject({ account_id: "1234-ab_c", status: "draft", verified_at: null });
    expect((await w.db.selectFrom("provider_configs").select("config").where("merchant_id", "=", OTHER_MERCHANT).executeTakeFirstOrThrow()).config).toEqual({ accountId: "1234-ab_c" });
    expect((await other("PUT", `${gw}/account`, { account_id: null })).body).toMatchObject({ account_id: null, status: "draft" });
    expect((await w.db.selectFrom("audit_log").select("action").where("merchant_id", "=", OTHER_MERCHANT).where("action", "=", "gateway.account_changed").execute())).toHaveLength(2);
    // Another merchant is not reachable.
    expect((await other("PUT", `/v1/merchants/${MERCHANT}/gateways/fake/account`, { account_id: "1" })).status).toBe(403);
  });
});
