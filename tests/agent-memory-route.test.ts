import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const enabled = vi.fn();
const list = vi.fn();
const forget = vi.fn();
const access = vi.fn();
vi.mock("@/server/agent/access", () => ({ agentEnabled: (...a: unknown[]) => enabled(...a) }));
vi.mock("@/server/agent/memory", () => ({ listRemembered: (...a: unknown[]) => list(...a), forgetAll: (...a: unknown[]) => forget(...a) }));
vi.mock("@/app/admin/(app)/m/[merchant]/_reports/access", () => ({ requireReportAccess: (...a: unknown[]) => access(...a) }));

const { GET, DELETE } = await import("@/app/admin/(app)/m/[merchant]/agent/memory/route");
const ctx = { params: Promise.resolve({ merchant: "a" }) };

describe("the memory route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    enabled.mockReturnValue(true);
    access.mockResolvedValue({ db: {}, access: { merchantId: "m1", membershipId: "u1", permissions: new Set(["report.read"]) } });
    list.mockResolvedValue([]);
    forget.mockResolvedValue(3);
  });

  it("is 404 with the switch off, before any access check or query", async () => {
    enabled.mockReturnValue(false);
    expect((await GET(new Request("http://x"), ctx)).status).toBe(404);
    expect((await DELETE(new Request("http://x"), ctx)).status).toBe(404);
    expect(access).not.toHaveBeenCalled();
  });

  it("is 404 without a membership", async () => {
    access.mockResolvedValue({ db: {}, access: { merchantId: "m1", membershipId: null } });
    expect((await GET(new Request("http://x"), ctx)).status).toBe(404);
    expect(list).not.toHaveBeenCalled();
  });

  it("does not list the questions of a persona the member may no longer ask", async () => {
    list.mockResolvedValue([{ id: 1, persona: "keuangan", question: "a" }, { id: 2, persona: "crm", question: "b" }]);
    expect((await (await GET(new Request("http://x"), ctx)).json()).items.map((i: { id: number }) => i.id)).toEqual([1]);
  });

  it("lists and forgets only for the merchant and member of the session", async () => {
    expect((await (await GET(new Request("http://x"), ctx)).json())).toEqual({ items: [] });
    expect(list).toHaveBeenCalledWith({}, "m1", "u1");
    expect(await (await DELETE(new Request("http://x"), ctx)).json()).toEqual({ removed: 3 });
    expect(forget).toHaveBeenCalledWith({}, "m1", "u1");
  });
});
