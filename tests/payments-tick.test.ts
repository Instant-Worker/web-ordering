import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const sweep = vi.hoisted(() => ({
  calls: 0,
  testCalls: 0,
  cashierFails: false,
}));
vi.mock("@/server/payments/online", () => ({
  sweepExpiredPayments: async () => {
    sweep.calls += 1;
    return { checked: 0, expired: 0, paid: 0, failed: 0 };
  },
}));
vi.mock("@/server/counter/qris", () => ({
  sweepCounterQris: async () => {
    sweep.calls += 1;
    return { checked: 0, ended: 0, paid: 0, failed: 0 };
  },
}));
vi.mock("@/server/order/test-orders", () => ({
  sweepExpiredTestOrders: async () => {
    sweep.testCalls += 1;
    return { deleted: 0 };
  },
}));
vi.mock("@/server/payments/pay/cashier", () => ({
  sendCashierRecords: async () => {
    if (sweep.cashierFails) throw new Error("database down");
    return { checked: 0, done: 0, retry: 0, failed: 0, skipped: 0 };
  },
}));
vi.mock("@/server/payments/fraud-signals", () => ({ reportFraudSignals: async () => [] }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
// The kill switches read platform_settings; this test has no database, so every switch is on.
vi.mock("@/server/platform/settings", () => ({ killSwitchOn: async () => true }));

const { POST } = await import("@/app/api/internal/payments/tick/route");
const { recordTelemetry, stopRecordingTelemetry } =
  await import("@/server/telemetry/posthog");

const SECRET = "payments-tick-secret-for-tests-0123456789";

/* The payment expiry tick (ADR-034): the cron secret, then the `payments-background-jobs` flag. */
const call = () =>
  POST(
    new Request("http://app.test/api/internal/payments/tick", {
      method: "POST",
      headers: { authorization: `Bearer ${SECRET}` },
    }) as never,
  );

describe("payments tick", () => {
  afterEach(() => {
    stopRecordingTelemetry();
    sweep.calls = 0;
    sweep.testCalls = 0;
    sweep.cashierFails = false;
    vi.unstubAllEnvs();
  });

  it("sweeps when the flag is on, which is its default without PostHog", async () => {
    vi.stubEnv("PAYMENTS_CRON_SECRET", SECRET);
    const events = recordTelemetry();
    const response = await call();
    expect(response.status).toBe(200);
    // Guest payments and the counter's QRIS.
    expect(sweep.calls).toBe(2);
    // Expired test orders go on the same tick (ADR-058).
    expect(sweep.testCalls).toBe(1);
    expect(await response.json()).toMatchObject({ testOrdersDeleted: 0 });
    expect(events.map((event) => event.event)).toEqual([
      "order.payment_tick_completed",
    ]);
    expect(events[0].properties).toMatchObject({
      checked: 0,
      expired: 0,
      paid: 0,
      failed: 0,
      counter_qris_checked: 0,
      counter_qris_ended: 0,
      counter_qris_failed: 0,
      test_orders_deleted: 0,
    });
    expect(events[0].properties.duration_ms).toEqual(expect.any(Number));
  });

  it("still reports the tick when sending Counter cash to Pay fails, and answers 500", async () => {
    vi.stubEnv("PAYMENTS_CRON_SECRET", SECRET);
    sweep.cashierFails = true;
    const events = recordTelemetry();
    const response = await call();
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ payCashier: { failed: 1 } });
    expect(events.map((event) => event.event)).toEqual([
      "order.payment_tick_completed",
    ]);
    expect(events[0].properties).toMatchObject({ pay_cashier_failed: 1 });
  });

  it("is paused by the payments-background-jobs flag, and says so", async () => {
    vi.stubEnv("PAYMENTS_CRON_SECRET", SECRET);
    const events = recordTelemetry({ "payments-background-jobs": false });
    const response = await call();
    expect(await response.json()).toEqual({
      skipped: "payments-background-jobs is off",
    });
    expect(sweep.calls).toBe(0);
    expect(events.map((e) => e.event)).toEqual(["order.payment_tick_skipped"]);
  });

  it("answers 404 without the cron secret", async () => {
    vi.stubEnv("PAYMENTS_CRON_SECRET", "other");
    expect((await call()).status).toBe(404);
    expect(sweep.calls).toBe(0);
  });
});
