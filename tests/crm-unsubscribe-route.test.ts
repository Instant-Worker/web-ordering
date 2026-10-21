import { createHash, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signUnsubscribeToken } from "@/server/crm/unsubscribe-token";

vi.mock("server-only", () => ({}));

const deps = vi.hoisted(() => ({ consumeRate: vi.fn(), change: vi.fn() }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/crm/db", () => ({ crmDb: () => ({}) }));
vi.mock("@/server/limits", () => ({ consumeRate: deps.consumeRate }));
vi.mock("@/server/crm/unsubscribe", () => ({ changeConsentByToken: deps.change }));

import { POST } from "@/app/api/crm/email/unsubscribe/[token]/route";

/*
 * Reviews of #546 (minor 1) and #565 (major), #562. Gmail and Yahoo post the RFC 8058 one-click from
 * their own shared addresses, so a tight limit per IP drops real unsubscribes. The limit is per token,
 * and a token is verified before any budget is spent, so a forged one writes no rate row: the rate
 * subjects stay bounded to links we sent. A coarse per-address limit remains as a flood stop.
 */
const SECRET = "u".repeat(40);
const MAIL_PROVIDER = "203.0.113.7";
const token = () => signUnsubscribeToken({ merchantId: randomUUID(), customerId: randomUUID(), channel: "email" }, { CRM_UNSUBSCRIBE_SECRET: SECRET })!;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const post = (value: string, body = "List-Unsubscribe=One-Click") =>
  POST(
    new NextRequest(`https://servana.test/api/crm/email/unsubscribe/${value}`, { method: "POST", body, headers: { "x-forwarded-for": MAIL_PROVIDER } }),
    { params: Promise.resolve({ token: value }) },
  );

describe("POST /api/crm/email/unsubscribe/[token]", () => {
  beforeEach(() => {
    vi.stubEnv("DATABASE_URL", "postgres://unused");
    vi.stubEnv("TRUSTED_PROXY_HOPS", "1");
    vi.stubEnv("CRM_UNSUBSCRIBE_SECRET", SECRET);
    deps.consumeRate.mockReset().mockResolvedValue(true);
    deps.change.mockReset().mockResolvedValue({ subscribed: false });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("counts each token on its own, and the shared address only against a coarse flood stop", async () => {
    const tokens = Array.from({ length: 400 }, token);
    for (const value of tokens) expect((await post(value)).status).toBe(200);
    expect(deps.change).toHaveBeenCalledTimes(400);
    const perToken = deps.consumeRate.mock.calls.filter(([, kind]) => kind === "unsubscribe_token").map(([, , subject]) => subject);
    expect(perToken).toEqual(tokens.map(hash));
    const perAddress = deps.consumeRate.mock.calls.filter(([, kind]) => kind === "unsubscribe_ip");
    expect(perAddress).toHaveLength(400);
    expect(perAddress.every(([, , subject]) => subject === MAIL_PROVIDER)).toBe(true);
  });

  it("answers a forged or malformed token as not found without spending any budget", async () => {
    for (const value of ["v1.acak.acak", `v1.${"a".repeat(40)}.${"b".repeat(43)}`, "bukan-token"]) {
      expect((await post(value)).status).toBe(404);
    }
    expect(deps.consumeRate).not.toHaveBeenCalled();
    expect(deps.change).not.toHaveBeenCalled();
  });

  it("refuses an oversized body before spending the token's budget", async () => {
    expect((await post(token(), "x".repeat(2048))).status).toBe(413);
    expect(deps.consumeRate).not.toHaveBeenCalled();
    expect(deps.change).not.toHaveBeenCalled();
  });

  it("answers 429 and changes nothing when one token is past its limit, or the address floods", async () => {
    deps.consumeRate.mockImplementation(async (_db, kind) => kind !== "unsubscribe_token");
    expect((await post(token())).status).toBe(429);
    deps.consumeRate.mockImplementation(async (_db, kind) => kind !== "unsubscribe_ip");
    expect((await post(token())).status).toBe(429);
    expect(deps.change).not.toHaveBeenCalled();
  });
});
