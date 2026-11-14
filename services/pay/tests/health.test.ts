import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProviderError } from "../src/adapter.ts";
import { pollOpenAttempts } from "../src/payments.ts";
import { recordGatewayError } from "../src/health.ts";
import { BASE_URL, MERCHANT, makeWorld, paymentBody, type World } from "./helpers.ts";

let w: World;
beforeAll(async () => {
  w = await makeWorld("health");
});
afterAll(async () => {
  await w?.close();
});

let k = 0;
const attempt = () => w.call("POST", "/v1/payments", { body: paymentBody(), key: `health-${++k}` });
const health = async () => {
  const gateways = (await w.call("GET", `/v1/merchants/${MERCHANT}/setup`)).body.gateways as { provider: string; health: string; degraded_since: string | null }[];
  return gateways.find((g) => g.provider === "fake")!;
};
const eventsOf = async (type: string) => ((await w.call("GET", `/v1/events?merchant_id=${MERCHANT}&limit=500`)).body.data as { type: string }[]).filter((e) => e.type === type);
const recoveredEvents = () => eventsOf("provider.recovered");
const degradedEvents = async () => ((await w.call("GET", `/v1/events?merchant_id=${MERCHANT}&limit=500`)).body.data as { type: string }[]).filter((e) => e.type === "provider.degraded");

describe.skipIf(!BASE_URL)("gateway health", () => {
  it("is degraded after three refused charges, says so once, and clears when a charge goes through", async () => {
    expect((await health()).health).toBe("ok");
    w.fake.state.failCreate = true;
    for (let i = 0; i < 2; i++) expect((await attempt()).status).toBe(502);
    expect((await health()).health).toBe("ok");
    expect(await degradedEvents()).toHaveLength(0);

    expect((await attempt()).status).toBe(502);
    expect(await health()).toMatchObject({ health: "degraded", degraded_since: expect.any(String) });
    expect(await degradedEvents()).toHaveLength(1);

    expect((await attempt()).status).toBe(502);
    expect(await degradedEvents()).toHaveLength(1);

    w.fake.state.failCreate = false;
    expect(await recoveredEvents()).toHaveLength(0);
    expect((await attempt()).status).toBe(201);
    expect((await health()).health).toBe("ok");
    expect(await recoveredEvents()).toHaveLength(1);
    // Healthy payments after that say nothing more.
    expect((await attempt()).status).toBe(201);
    expect(await recoveredEvents()).toHaveLength(1);
  });

  it("announces once when the refusals arrive together", async () => {
    w.clock.now = new Date(w.clock.now.getTime() + 10 * 60_000);
    const before = (await degradedEvents()).length;
    const config = await w.db.selectFrom("provider_configs").select("provider_config_id").where("merchant_id", "=", MERCHANT).where("provider", "=", "fake").executeTakeFirstOrThrow();
    await Promise.all(Array.from({ length: 8 }, () => recordGatewayError(w.deps, MERCHANT, config.provider_config_id, "fake")));
    expect((await health()).health).toBe("degraded");
    expect((await degradedEvents()).length - before).toBe(1);
  });

  it("clears by itself when the errors age out, and a new episode is announced again", async () => {
    w.clock.now = new Date(w.clock.now.getTime() + 1_000);
    w.fake.state.failCreate = true;
    for (let i = 0; i < 3; i++) await attempt();
    expect((await health()).health).toBe("degraded");
    expect(await recoveredEvents()).toHaveLength(1);
    w.clock.now = new Date(w.clock.now.getTime() + 6 * 60_000);
    // The episode ended by time alone, with no charge accepted: reading the setup says it recovered, once.
    expect((await health()).health).toBe("ok");
    expect(await recoveredEvents()).toHaveLength(2);
    expect((await health()).health).toBe("ok");
    expect(await recoveredEvents()).toHaveLength(2);
    for (let i = 0; i < 3; i++) await attempt();
    expect(await degradedEvents()).toHaveLength(3);
    w.fake.state.failCreate = false;
  });
  it("counts a gateway that cannot answer status checks, but not one that refuses the question or one flaky attempt", async () => {
    w.clock.now = new Date(w.clock.now.getTime() + 10 * 60_000);
    expect((await attempt()).status).toBe(201);
    expect((await health()).health).toBe("ok");
    const original = w.deps.adapters.fake!.getCharge;
    const tick = async () => {
      w.clock.now = new Date(w.clock.now.getTime() + 11_000);
      await pollOpenAttempts(w.deps);
    };
    const errorRows = async () => Number((await w.db.selectFrom("audit_log").select((eb) => eb.fn.countAll().as("n")).where("action", "=", "gateway.error").where("created_at", ">", new Date(w.clock.now.getTime() - 5 * 60_000)).executeTakeFirstOrThrow()).n);
    try {
      w.deps.adapters.fake!.getCharge = async () => {
        throw new ProviderError("fake gateway is down", false);
      };
      for (let i = 0; i < 4; i++) await tick();
      expect((await health()).health).toBe("ok");
      // One stuck attempt asked again and again is one error, not a down gateway.
      w.deps.adapters.fake!.getCharge = async () => {
        throw new ProviderError("fake gateway timed out", true);
      };
      for (let i = 0; i < 4; i++) await tick();
      expect((await health()).health).toBe("ok");
      // Three different attempts failing is.
      expect((await attempt()).status).toBe(201);
      expect((await attempt()).status).toBe(201);
      for (let i = 0; i < 3; i++) await tick();
      expect((await health()).health).toBe("degraded");
      // While degraded the outage writes about one row a minute, not one per poll.
      const before = await errorRows();
      for (let i = 0; i < 12; i++) await tick();
      expect((await errorRows()) - before).toBeLessThanOrEqual(8);
      expect((await health()).health).toBe("degraded");
    } finally {
      w.deps.adapters.fake!.getCharge = original;
    }
  });
});
