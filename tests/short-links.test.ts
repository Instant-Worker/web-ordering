import { existsSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const { SHORT_CODE, newShortCode, resolveShortLink, shortCodeFor } = await import("@/server/receipts/short-links");
const { shortReceiptLink } = await import("@/server/receipts/links");

/*
 * Short links in WhatsApp receipts (#690, ADR-085): random codes, one per target, scoped to the
 * merchant in the address, the same answer for every code that cannot be opened, and the old
 * status and token links left as they were.
 */

describe("short codes", () => {
  it("are 12 base62 characters from the CSPRNG, not a sequence", () => {
    const codes = Array.from({ length: 2000 }, newShortCode);
    for (const code of codes) expect(code).toMatch(SHORT_CODE);
    expect(new Set(codes).size).toBe(codes.length);
    // Every character of the alphabet turns up: no narrowed or biased set.
    expect(new Set(codes.join("")).size).toBe(62);
  });

  it("make a link under the merchant's own address, from ORDER_BASE_URL", () => {
    expect(shortReceiptLink("https://order.example.com", "kedai-qa-satu", "Ab3dE5fG7hJ9")).toBe("https://order.example.com/order/kedai-qa-satu/s/Ab3dE5fG7hJ9");
  });
});

describe("the old links stay as they were (PM CRM on #690)", () => {
  it("keeps the status page and the token page routes", () => {
    for (const route of ["status/[orderId]/page.tsx", "struk/[token]/page.tsx"]) {
      expect(existsSync(path.join(process.cwd(), "src/app/order/[tenantSlug]/(order)", route)), route).toBe(true);
    }
  });

  it("still opens the status page for the order id in an old link", async () => {
    const { default: OrderStatusPage } = await import("@/app/order/[tenantSlug]/(order)/status/[orderId]/page");
    const page = await OrderStatusPage({ params: Promise.resolve({ orderId: "C85565D0-75F6-4D5C-BBF4-47DCA70EA288" }) });
    expect(page.props).toEqual({ orderId: "c85565d0-75f6-4d5c-bbf4-47dca70ea288" });
  });
});

describe.skipIf(!testDatabaseUrl)("short links against PostgreSQL", () => {
  let db: Kysely<DB>;
  let nostro: Menu;
  let GET: typeof import("@/app/order/[tenantSlug]/s/[code]/route").GET;
  let seq = 0;

  const order = async (menu: Menu) =>
    (
      await db
        .insertInto("orders")
        .values({
          merchant_id: menu.merchantId,
          store_id: menu.storeIds[0],
          channel: "takeaway",
          business_date: "2026-10-29",
          rounding_mode: "none",
          order_no: `A${String(++seq).padStart(3, "0")}`,
          subtotal: 12_500,
          grand_total: 12_500,
          status: "completed",
          payment_status: "paid",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  const target = (menu: Menu, orderId: string, receiptId: string | null = null) => ({ merchantId: menu.merchantId, storeId: menu.storeIds[0], orderId, receiptId });
  const receiptRow = async (menu: Menu, orderId: string, phone: string) =>
    db
      .insertInto("order_receipts")
      .values({ merchant_id: menu.merchantId, store_id: menu.storeIds[0], order_id: orderId, token: "t".repeat(20) + newShortCode(), phone })
      .returning(["id", "token"])
      .executeTakeFirstOrThrow();
  const open = (slug: string, code: string, ip: string | null = "203.0.113.7") =>
    GET(new NextRequest(`https://servana.test/order/${slug}/s/${code}`, { headers: ip ? { "x-forwarded-for": ip } : {} }), { params: Promise.resolve({ tenantSlug: slug, code }) });

  beforeAll(async () => {
    db = await freshDatabase();
    nostro = await seedMerchant(db, "kedai-qa-satu");
    await seedMerchant(db, "kedai-lain");
    vi.stubEnv("DATABASE_URL", testDatabaseUrl!);
    vi.stubEnv("TRUSTED_PROXY_HOPS", "1");
    ({ GET } = await import("@/app/order/[tenantSlug]/s/[code]/route"));
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await (await import("@/server/db/client")).getDb().destroy();
    await db?.destroy();
  });

  it("gives one order the same code every time, and a receipt row its own", async () => {
    const id = await order(nostro);
    const code = await shortCodeFor(db, target(nostro, id));
    expect(code).toMatch(SHORT_CODE);
    expect(await shortCodeFor(db, target(nostro, id))).toBe(code);
    // Callers racing on one order insert once.
    expect(new Set(await Promise.all(Array.from({ length: 8 }, () => shortCodeFor(db, target(nostro, id)))))).toEqual(new Set([code]));
    const row = await receiptRow(nostro, id, "+6281234567890");
    const receiptCode = await shortCodeFor(db, target(nostro, id, row.id));
    expect(receiptCode).not.toBe(code);
    expect(await shortCodeFor(db, target(nostro, id, row.id))).toBe(receiptCode);
    expect(await db.selectFrom("short_links").select("code").where("order_id", "=", id).execute()).toHaveLength(2);
  });

  it("leads to the old status page or token page, only under its own merchant", async () => {
    const id = await order(nostro);
    const code = await shortCodeFor(db, target(nostro, id));
    expect(await resolveShortLink(db, "kedai-qa-satu", code)).toBe(`/order/kedai-qa-satu/status/${id}`);
    const row = await receiptRow(nostro, id, "+6281234567891");
    expect(await resolveShortLink(db, "kedai-qa-satu", await shortCodeFor(db, target(nostro, id, row.id)))).toBe(`/order/kedai-qa-satu/struk/${row.token}`);
    // Another merchant's address does not open it.
    expect(await resolveShortLink(db, "kedai-lain", code)).toBeNull();
    // A row that names another order's receipt (never written by shortCodeFor) does not open that token page.
    const strangerRow = await receiptRow(nostro, await order(nostro), "+6281234567892");
    const forged = newShortCode();
    await db.insertInto("short_links").values({ code: forged, merchant_id: nostro.merchantId, store_id: nostro.storeIds[0], order_id: id, receipt_id: strangerRow.id }).execute();
    expect(await resolveShortLink(db, "kedai-qa-satu", forged)).toBeNull();
  });

  it("answers nothing for a malformed or unknown code, or one whose order is gone", async () => {
    for (const code of ["", "abc", "Ab3dE5fG7hJ9x", "Ab3dE5fG7h-9", "' OR 1=1 --", newShortCode()]) expect(await resolveShortLink(db, "kedai-qa-satu", code)).toBeNull();
    const id = await order(nostro);
    const code = await shortCodeFor(db, target(nostro, id));
    await db.deleteFrom("orders").where("id", "=", id).execute();
    expect(await db.selectFrom("short_links").select("code").where("code", "=", code).execute()).toEqual([]);
    expect(await resolveShortLink(db, "kedai-qa-satu", code)).toBeNull();
  });

  it("redirects a known code with a 302 to the status page, never cached or passed on", async () => {
    const id = await order(nostro);
    const response = await open("kedai-qa-satu", await shortCodeFor(db, target(nostro, id)));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`/order/kedai-qa-satu/status/${id}`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("sends every code that cannot be opened to the same page, and stops one address guessing", async () => {
    const id = await order(nostro);
    const good = await shortCodeFor(db, target(nostro, id));
    const unknown = { status: 302, location: "/order/kedai-qa-satu/s" };
    const answer = async (response: Response) => ({ status: response.status, location: response.headers.get("location") });
    // Malformed, unknown, and a real code under another merchant: one answer.
    expect(await answer(await open("kedai-qa-satu", "x"))).toEqual(unknown);
    expect(await answer(await open("kedai-qa-satu", newShortCode()))).toEqual(unknown);
    expect(await answer(await open("kedai-lain", good, "198.51.100.1"))).toEqual({ status: 302, location: "/order/kedai-lain/s" });
    for (let i = 0; i < 28; i++) await open("kedai-qa-satu", newShortCode());
    // Past 30 misses even a real code answers as unknown from that address, so a hit says nothing.
    expect(await answer(await open("kedai-qa-satu", good))).toEqual(unknown);
    expect(await answer(await open("kedai-qa-satu", good, "198.51.100.2"))).toEqual({ status: 302, location: `/order/kedai-qa-satu/status/${id}` });
    // Only misses are counted.
    const counted = await db.selectFrom("rate_events").select("subject").where("kind", "=", "short_link_miss_ip").execute();
    expect(counted.filter((r) => r.subject === "203.0.113.7")).toHaveLength(30);
    expect(counted.filter((r) => r.subject === "198.51.100.2")).toHaveLength(0);
  });

  it("does not pool guests with no known address into one limit (Hermes m1 on #694)", async () => {
    const id = await order(nostro);
    const good = await shortCodeFor(db, target(nostro, id));
    vi.stubEnv("TRUSTED_PROXY_HOPS", "0");
    try {
      for (let i = 0; i < 35; i++) await open("kedai-qa-satu", newShortCode(), null);
      const response = await open("kedai-qa-satu", good, null);
      expect(response.headers.get("location")).toBe(`/order/kedai-qa-satu/status/${id}`);
    } finally {
      vi.stubEnv("TRUSTED_PROXY_HOPS", "1");
    }
    expect(await db.selectFrom("rate_events").select("subject").where("kind", "=", "short_link_miss_ip").where("subject", "not in", ["203.0.113.7", "198.51.100.1", "198.51.100.2"]).execute()).toEqual([]);
  });
});
