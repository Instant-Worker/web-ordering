import { createHash, createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/limits", () => ({ consumeRate: async () => true }));
vi.mock("@/server/telemetry/posthog", () => ({ trackServer: () => {}, captureServerError: () => {}, systemActor: () => ({}) }));

import { POST } from "@/app/api/payments/singapay/notification/route";

/*
 * The dashboard's "test notification" button posts a canned body with no signature headers. It must be
 * acknowledged (200) or the dashboard reports the endpoint broken, but it must not open the door: an
 * unsigned body that carries an `event` is still refused, so a real delivery that lost its headers is
 * retried by Singapay instead of being silently dropped.
 */
const SECRET = "s".repeat(64);
const HMAC_KEY = "h".repeat(40);
const PATH = "/api/payments/singapay/notification";

const sortKeys = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sortKeys)
    : value && typeof value === "object"
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]))
      : value;

const signed = (body: unknown, key = SECRET) => {
  const raw = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const hashed = createHash("sha256").update(JSON.stringify(sortKeys(body)), "utf8").digest("hex");
  const signature = createHmac("sha512", key).update(`POST:${PATH}:token-1:${hashed}:${timestamp}`, "utf8").digest("hex");
  return { raw, headers: { "content-type": "application/json", "x-signature": signature, "x-timestamp": timestamp, authorization: "Bearer token-1" } };
};

const post = (raw: string, headers: Record<string, string> = {}) =>
  POST(new NextRequest(`https://servana.test${PATH}`, { method: "POST", body: raw, headers }));

const QRIS_PAID = {
  event: "qris-acquirer-transaction",
  data: { transaction: { id: 10767, reff_no: "1839179436017164214", merchant_reff_no: "pay-1", status: "paid", total_amount: { value: 1000, currency: "IDR" } } },
};

describe("POST /api/payments/singapay/notification", () => {
  beforeEach(() => {
    vi.stubEnv("DATABASE_URL", "postgres://unused");
    vi.stubEnv("SINGAPAY_CLIENT_ID", "client-test");
    vi.stubEnv("SINGAPAY_CLIENT_SECRET", SECRET);
    vi.stubEnv("SINGAPAY_API_KEY", "partner-test");
    vi.stubEnv("SINGAPAY_HMAC_KEY", HMAC_KEY);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("acknowledges the dashboard's unsigned test ping without acting on it", async () => {
    const response = await post(JSON.stringify({ status: 200, success: true, data: "VA Payment Notification testing" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "success", outcome: "test_ping" });
  });

  it("still refuses an unsigned body that carries an event", async () => {
    const response = await post(JSON.stringify(QRIS_PAID));
    expect(response.status).toBe(401);
  });

  it("accepts a signed QRIS delivery, with the client secret or the HMAC validation key", async () => {
    for (const key of [SECRET, HMAC_KEY]) {
      const { raw, headers } = signed(QRIS_PAID, key);
      const response = await post(raw, headers);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: "success", outcome: "qris_paid" });
    }
  });

  it("refuses a signed body whose signature does not match", async () => {
    const { raw, headers } = signed(QRIS_PAID);
    const response = await post(raw, { ...headers, "x-signature": "0".repeat(128) });
    expect(response.status).toBe(401);
  });
});
