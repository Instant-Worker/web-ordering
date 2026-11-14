import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const enabled = vi.fn();
const status = vi.fn();
const access = vi.fn();
vi.mock("@/server/agent/access", () => ({ agentEnabled: (...a: unknown[]) => enabled(...a) }));
vi.mock("@/server/agent/quota", () => ({ getAgentQuotaStatus: (...a: unknown[]) => status(...a) }));
vi.mock("@/app/admin/(app)/m/[merchant]/_reports/access", () => ({ requireReportAccess: (...a: unknown[]) => access(...a) }));
const { GET } = await import("@/app/admin/(app)/m/[merchant]/agent/quota/route");
const ctx = { params: Promise.resolve({ merchant: "a" }) };

describe("the quota route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    enabled.mockReturnValue(true);
    access.mockResolvedValue({ db: {}, access: { merchantId: "m1", membershipId: "u1", permissions: new Set(["report.read", "crm.read", "menu.read"]) } });
    status.mockResolvedValue({ quota: 1000, used: 10, remaining: 990, percent: 1, state: "ok", resetsOn: "2026-12-01" });
  });
  it("is 404 with the switch off before any query, and without a membership", async () => {
    enabled.mockReturnValue(false);
    expect((await GET(new Request("http://x"), ctx)).status).toBe(404);
    expect(access).not.toHaveBeenCalled();
    enabled.mockReturnValue(true);
    access.mockResolvedValue({ db: {}, access: { merchantId: "m1", membershipId: null } });
    expect((await GET(new Request("http://x"), ctx)).status).toBe(404);
  });
  it("gives the pool of every persona of the session's merchant", async () => {
    const body = (await (await GET(new Request("http://x"), ctx)).json()) as { items: { persona: string; remaining: number }[] };
    expect(body.items.map((i) => i.persona).sort()).toEqual(["crm", "kasir", "keuangan", "onboarding", "operasional", "owner", "pajak"]);
    expect(status).toHaveBeenCalledWith({}, "m1", "keuangan");
  });
  it("leaves out the pool of a persona the member may not ask", async () => {
    access.mockResolvedValue({ db: {}, access: { merchantId: "m1", membershipId: "u1", permissions: new Set(["report.read"]) } });
    const body = (await (await GET(new Request("http://x"), ctx)).json()) as { items: { persona: string }[] };
    expect(body.items.map((i) => i.persona)).not.toContain("crm");
  });
});
