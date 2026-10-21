import { NextRequest } from "next/server";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { crmDb } from "@/server/crm/db";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import { signUnsubscribeToken } from "@/server/crm/unsubscribe-token";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/*
 * Review of #565 (major and minor 3, #562), against PostgreSQL with the real limiter: a forged token
 * writes no rate_events row, an oversized body spends nothing, and one link posted past its limit is
 * refused while another link from the same shared address still goes through.
 */
const SECRET = "u".repeat(40);
const T0 = new Date("2026-10-21T03:00:00Z");

describe.skipIf(!testDatabaseUrl)("one-click unsubscribe route against PostgreSQL", () => {
  let db: Kysely<DB>;
  let menu: Menu;
  let POST: typeof import("@/app/api/crm/email/unsubscribe/[token]/route").POST;
  let seq = 0;

  const linkFor = async () => {
    const customerId = (await identifyCustomer(crmDb(db), menu.merchantId, { email: `rute${++seq}@contoh.test` }, T0))!.customerId;
    await recordConsent(crmDb(db), menu.merchantId, customerId, "email", true, "checkout", null, T0);
    return signUnsubscribeToken({ merchantId: menu.merchantId, customerId, channel: "email" }, { CRM_UNSUBSCRIBE_SECRET: SECRET })!;
  };
  const post = (token: string, body = "List-Unsubscribe=One-Click") =>
    POST(new NextRequest(`https://servana.test/api/crm/email/unsubscribe/${token}`, { method: "POST", body, headers: { "x-forwarded-for": "203.0.113.7" } }), {
      params: Promise.resolve({ token }),
    });
  const rateRows = () => db.selectFrom("rate_events").select(["kind", "subject"]).where("kind", "like", "unsubscribe_%").execute();

  beforeAll(async () => {
    db = await freshDatabase();
    menu = await seedMerchant(db, "nostro");
    vi.stubEnv("DATABASE_URL", testDatabaseUrl!);
    vi.stubEnv("TRUSTED_PROXY_HOPS", "1");
    vi.stubEnv("CRM_UNSUBSCRIBE_SECRET", SECRET);
    ({ POST } = await import("@/app/api/crm/email/unsubscribe/[token]/route"));
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await (await import("@/server/db/client")).getDb().destroy();
    await db?.destroy();
  });

  it("writes no rate row for a forged token, or for an oversized body", async () => {
    for (let i = 0; i < 25; i++) expect((await post(`v1.${"a".repeat(30 + i)}.${"b".repeat(43)}`)).status).toBe(404);
    expect((await post(await linkFor(), "x".repeat(2048))).status).toBe(413);
    expect(await rateRows()).toEqual([]);
  });

  it("refuses one link posted past 30 in ten minutes, and still takes another link from the same address", async () => {
    const busy = await linkFor();
    const answers = [];
    for (let i = 0; i < 31; i++) answers.push((await post(busy)).status);
    expect(answers.slice(0, 30).every((status) => status === 200)).toBe(true);
    expect(answers[30]).toBe(429);
    expect((await post(await linkFor())).status).toBe(200);
    const rows = await rateRows();
    expect(rows.filter((r) => r.kind === "unsubscribe_token")).toHaveLength(31);
    expect(rows.filter((r) => r.kind === "unsubscribe_ip")).toHaveLength(32);
  });
});
