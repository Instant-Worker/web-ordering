import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const deps = vi.hoisted(() => ({ consumeRate: vi.fn(), change: vi.fn() }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/crm/db", () => ({ crmDb: () => ({}) }));
vi.mock("@/server/limits", () => ({ consumeRate: deps.consumeRate }));
vi.mock("@/server/crm/unsubscribe", () => ({ changeConsentByToken: deps.change }));

import { POST } from "@/app/api/crm/email/unsubscribe/[token]/route";

/*
 * Review of #546 (minor 1, #562): Gmail and Yahoo post the RFC 8058 one-click from their own shared
 * addresses, so a limit per IP would drop real unsubscribes once a campaign works. The limit is per
 * token: one link posted over and over is held, many links from one address all go through.
 */
const MAIL_PROVIDER = "203.0.113.7";
const post = (token: string) =>
  POST(
    new NextRequest(`https://servana.test/api/crm/email/unsubscribe/${token}`, {
      method: "POST",
      body: "List-Unsubscribe=One-Click",
      headers: { "x-forwarded-for": MAIL_PROVIDER },
    }),
    { params: Promise.resolve({ token }) },
  );

describe("POST /api/crm/email/unsubscribe/[token]", () => {
  beforeEach(() => {
    vi.stubEnv("DATABASE_URL", "postgres://unused");
    vi.stubEnv("TRUSTED_PROXY_HOPS", "1");
    deps.consumeRate.mockReset().mockResolvedValue(true);
    deps.change.mockReset().mockResolvedValue({ subscribed: false });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("counts each token on its own, never the mail provider's shared address", async () => {
    for (let i = 0; i < 400; i++) expect((await post(`v1.tamu${i}.sig`)).status).toBe(200);
    expect(deps.change).toHaveBeenCalledTimes(400);
    const subjects = deps.consumeRate.mock.calls.map(([, kind, subject]) => `${kind}:${subject}`);
    expect(new Set(subjects).size).toBe(400);
    expect(deps.consumeRate.mock.calls.every(([, kind]) => kind === "unsubscribe_token")).toBe(true);
    expect(subjects.some((s) => s.includes(MAIL_PROVIDER))).toBe(false);
  });

  it("keys the limit on a hash of the token, so the rate table holds no usable link", async () => {
    await post("v1.rahasia.sig");
    const [, , subject] = deps.consumeRate.mock.calls[0];
    expect(subject).toBe(createHash("sha256").update("v1.rahasia.sig").digest("hex"));
  });

  it("answers 429 and changes nothing when one token is posted past its limit", async () => {
    deps.consumeRate.mockResolvedValueOnce(false);
    expect((await post("v1.ulang.sig")).status).toBe(429);
    expect(deps.change).not.toHaveBeenCalled();
  });
});
