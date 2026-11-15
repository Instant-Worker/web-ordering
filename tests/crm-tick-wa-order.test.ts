import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const menuBooks = vi.hoisted(() => vi.fn());
const m = vi.hoisted(() => ({ runCrmTick: vi.fn(), runWaOrderQueue: vi.fn(), prune: vi.fn(), flag: vi.fn() }));
vi.mock("@/server/crm-bridge", () => ({ runCrmTick: m.runCrmTick }));
vi.mock("@/server/crm-bridge/cron", () => ({ cronAuthorized: () => true }));
vi.mock("@/server/crm/messaging", () => ({ configuredSender: () => ({}) }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
// The kill switches read platform_settings; this test has no database, so every switch is on.
vi.mock("@/server/platform/settings", () => ({ killSwitchOn: async () => true }));
vi.mock("@/server/ai/order-agent", () => ({ getOrderInterpreter: () => null }));
vi.mock("@/server/order/wa/menu-book-store", () => ({ refreshDueMenuBooks: menuBooks }));
vi.mock("@/server/storage/object-storage", () => ({ getObjectStorage: () => null }));
vi.mock("@/server/order/wa/queue", () => ({ runWaOrderQueue: m.runWaOrderQueue, pruneWaOrderMessages: m.prune }));
vi.mock("@/server/telemetry/posthog", () => ({
  captureServerError: vi.fn(),
  isFlagEnabled: m.flag,
  systemActor: () => ({}),
  trackServer: vi.fn(),
  withServerSpan: (_name: string, operation: () => unknown) => operation(),
}));

import { POST } from "@/app/api/internal/crm/tick/route";

const call = () => POST(new Request("https://servana.test/api/internal/crm/tick", { method: "POST" }) as unknown as NextRequest);

describe("POST /api/internal/crm/tick and the order conversation's queue", () => {
  beforeEach(() => {
    for (const fn of Object.values(m)) fn.mockReset();
    m.flag.mockResolvedValue(true);
    m.runWaOrderQueue.mockResolvedValue({ read: 0, sent: 0, failed: 0, errors: [] });
    m.prune.mockResolvedValue(0);
    menuBooks.mockReset();
    menuBooks.mockResolvedValue({ checked: 0, rendered: 0, failed: 0 });
  });

  it("still works the order queue when the CRM flag is off, and does not run the CRM tick", async () => {
    m.flag.mockResolvedValue(false);
    const response = await call();
    expect(response.status).toBe(200);
    expect(m.runCrmTick).not.toHaveBeenCalled();
    expect(m.runWaOrderQueue).toHaveBeenCalledTimes(1);
  });

  it("works the order queue even when the CRM tick throws, and answers 500", async () => {
    m.runCrmTick.mockRejectedValue(new Error("boom"));
    const response = await call();
    expect(m.runWaOrderQueue).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).toContain("crm: boom");
  });
});

describe("POST /api/internal/crm/tick when a step hangs", () => {
  beforeEach(() => {
    for (const fn of Object.values(m)) fn.mockReset();
    m.flag.mockResolvedValue(true);
    m.runWaOrderQueue.mockResolvedValue({ read: 0, sent: 0, failed: 0, errors: [] });
    m.prune.mockResolvedValue(0);
    menuBooks.mockReset();
    menuBooks.mockResolvedValue({ checked: 0, rendered: 0, failed: 0 });
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  // The route keeps a module-level "menu book running" flag; a fresh copy per test keeps a hung book from leaking into the next test.
  const freshCall = async () => {
    vi.resetModules();
    const route = await import("@/app/api/internal/crm/tick/route");
    return route.POST(new Request("https://servana.test/api/internal/crm/tick", { method: "POST" }) as unknown as NextRequest);
  };

  it("gives up on a CRM tick that never ends, still works the queue, and answers 500", async () => {
    m.runCrmTick.mockReturnValue(new Promise(() => undefined));
    const pending = freshCall();
    await vi.advanceTimersByTimeAsync(26_000);
    const response = await pending;
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).toContain("crm: crm tick took longer than 25s");
    expect(m.runWaOrderQueue).toHaveBeenCalledTimes(1);
  });

  it("answers without waiting for the menu book", async () => {
    m.runCrmTick.mockResolvedValue({ errors: [], relay: { applied: 0, failed: 0 }, ownerSummary: { built: 0, sent: 0, failed: 0, waiting: 0 } });
    menuBooks.mockReturnValue(new Promise(() => undefined));
    const response = await freshCall();
    expect(response.status).toBe(200);
    expect(menuBooks).toHaveBeenCalledTimes(1);
  });

  it("lets the next tick start a menu-book pass after one that stalled", async () => {
    m.runCrmTick.mockResolvedValue({ errors: [], relay: { applied: 0, failed: 0 }, ownerSummary: { built: 0, sent: 0, failed: 0, waiting: 0 } });
    menuBooks.mockReturnValue(new Promise(() => undefined));
    vi.resetModules();
    const { POST: tick } = await import("@/app/api/internal/crm/tick/route");
    const run = () => tick(new Request("https://servana.test/api/internal/crm/tick", { method: "POST" }) as unknown as NextRequest);
    await run();
    await run();
    expect(menuBooks).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(121_000);
    await run();
    expect(menuBooks).toHaveBeenCalledTimes(2);
  });
});
