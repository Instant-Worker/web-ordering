import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { freshDatabase, seedMerchant, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/*
 * QA round 2, X-1 (#507, R-X-1-01 / T-X-1-01): an order detail that does not exist answered HTTP 200
 * with "Halaman tidak ditemukan" — a soft 404, which monitoring and crawlers read as a real page.
 * `/admin/m/grup-qa-dua/orders/00000000-0000-0000-0000-000000000000` and `/orders/does-not-exist`
 * both did it, while a wrong merchant slug already answered 404.
 *
 * The page cannot fix this by itself: `m/[merchant]/loading.tsx` streams the shell before
 * `notFound()` runs, so the status is already on the wire — the same reason a receipt's token moved
 * into `proxy.ts` (#635). The answer therefore has to come from the proxy, and this case is written
 * from the proxy's side: a missing detail 404s, a real one and every other Studio page pass through.
 */

const proxy = await import("@/proxy");
const get = (path: string) => proxy.proxy(new NextRequest(`https://servana.test${path}`));

describe.skipIf(!testDatabaseUrl)("a Studio order detail that does not exist (#507)", () => {
  let existing = "";

  beforeAll(async () => {
    const db = await freshDatabase();
    const menu = await seedMerchant(db, "kedai-qa-satu");
    existing = (
      await db
        .insertInto("orders")
        .values({
          merchant_id: menu.merchantId,
          store_id: menu.storeIds[0],
          channel: "takeaway",
          business_date: "2026-11-03",
          rounding_mode: "none",
          order_no: "A001",
          subtotal: 25_000,
          grand_total: 25_000,
          status: "completed",
          payment_status: "paid",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    vi.stubEnv("DATABASE_URL", testDatabaseUrl!);
    await db.destroy();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await (await import("@/server/db/client")).getDb().destroy();
  });

  it("answers 404 for an id that is not a uuid, and for a uuid nothing has", async () => {
    expect((await get("/admin/m/kedai-qa-satu/orders/does-not-exist")).status).toBe(404);
    expect((await get("/admin/m/kedai-qa-satu/orders/00000000-0000-0000-0000-000000000000")).status).toBe(404);
  });

  it("says so in words with a way back, not a blank page", async () => {
    const res = await get("/admin/m/kedai-qa-satu/orders/does-not-exist");
    const html = await res.text();
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(html).toContain("Pesanan tidak ditemukan");
    expect(html).toContain("/admin/m/kedai-qa-satu/orders\"");
  });

  it("still opens a real order, so the fix cannot lock the owner out of a page that exists", async () => {
    expect((await get(`/admin/m/kedai-qa-satu/orders/${existing}`)).status).toBe(200);
  });

  it("leaves the order list, the CSV export and the rest of Studio alone, so nothing else changed", async () => {
    for (const path of ["/admin/m/kedai-qa-satu/orders", "/admin/m/kedai-qa-satu/orders/export?from=2026-11-01&to=2026-11-03", "/admin/m/kedai-qa-satu/sales", "/admin/m/kedai-qa-satu"]) {
      expect((await get(path)).status, path).toBe(200);
    }
  });
});
