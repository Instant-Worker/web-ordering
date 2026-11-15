import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ allow: { ip: true, email: true }, requests: [] as string[], mails: 0, known: true, pending: [] as Array<() => Promise<void>> }));
vi.mock("next/server", () => ({ after: (fn: () => Promise<void>) => void state.pending.push(fn) }));
vi.mock("@/server/http/form-size", () => ({ FORM_TOO_LARGE: "besar", smallFormTooLarge: async () => false }));
vi.mock("@/server/auth/session", () => ({ requestMeta: async () => ({ ip: "1.2.3.4", userAgent: null }) }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/crm/providers", () => ({ configuredSender: () => ({}) }));
vi.mock("@/server/telemetry/posthog", () => ({ trackServer: () => {} }));
vi.mock("@/server/limits", () => ({
  consumeRate: async (_db: unknown, kind: string, subject: string) => {
    state.requests.push(`${kind}:${subject.length > 20 ? "hash" : subject}`);
    return kind === "forgot_password_ip" ? state.allow.ip : state.allow.email;
  },
}));
vi.mock("@/server/auth/reset-email", () => ({ sendResetEmail: async () => void state.mails++ }));
vi.mock("@/server/platform/people", () => ({
  SELF_RESET_TTL_MS: 3_600_000,
  requestSelfPasswordReset: async () => (state.known ? { token: "t".repeat(30), email: "a@b.id", fullName: "A", userId: "u", expiresAt: new Date() } : null),
}));

const { forgotPasswordAction } = await import("../src/app/admin/lupa/actions");
const form = (email: string) => {
  const f = new FormData();
  f.set("email", email);
  return f;
};
const flush = async () => {
  for (const job of state.pending.splice(0)) await job();
};

describe("forgotPasswordAction", () => {
  beforeEach(() => {
    state.allow = { ip: true, email: true };
    state.requests = [];
    state.mails = 0;
    state.known = true;
    state.pending = [];
  });

  it("answers the same for a known and an unknown address", async () => {
    const known = await forgotPasswordAction({}, form("dewi@contoh.id"));
    await flush();
    expect(state.mails).toBe(1);
    state.known = false;
    const unknown = await forgotPasswordAction({}, form("dewi@contoh.id"));
    await flush();
    expect(state.mails).toBe(1);
    expect(unknown).toEqual(known);
    expect(known).toEqual({ sent: true, email: "dewi@contoh.id" });
  });

  it("rejects a malformed address before counting anything", async () => {
    expect((await forgotPasswordAction({}, form("bukan-email"))).error).toBe("Format email belum benar.");
    expect(state.requests).toEqual([]);
  });

  it("counts the network and a hash of the address, never the address", async () => {
    await forgotPasswordAction({}, form("dewi@contoh.id"));
    expect(state.requests).toEqual(["forgot_password_ip:1.2.3.4", "forgot_password_email:hash"]);
  });

  it("says nothing different and sends nothing when one address asks too often", async () => {
    state.allow.email = false;
    const result = await forgotPasswordAction({}, form("dewi@contoh.id"));
    await flush();
    expect(result.sent).toBe(true);
    expect(state.mails).toBe(0);
  });

  it("refuses a network that asks too often, without touching the address bucket", async () => {
    state.allow.ip = false;
    const result = await forgotPasswordAction({}, form("dewi@contoh.id"));
    expect(result.error).toMatch(/Terlalu banyak/);
    expect(state.requests).toEqual(["forgot_password_ip:1.2.3.4"]);
  });
});
