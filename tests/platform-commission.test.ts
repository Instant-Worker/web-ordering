import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { createMerchantAccount } from "@/server/onboarding/service";

vi.mock("server-only", () => ({}));

const { parseProposal, jakartaDate, effectiveRateBps, proposeCommission, decideCommission, cancelCommission } = await import("@/server/platform/commission");
const { changeSetting } = await import("@/server/platform/settings");
const { PlatformError } = await import("@/server/platform/merchants");

describe("parseProposal", () => {
  it("turns percent into basis points and refuses nonsense", () => {
    expect(parseProposal({ rate: "2", effectiveFrom: "2026-12-01", note: " " })).toEqual({ rateBps: 200, effectiveFrom: "2026-12-01", note: null });
    expect(parseProposal({ rate: "1,5", effectiveFrom: "2026-12-01", note: "x" }).rateBps).toBe(150);
    expect(parseProposal({ rate: "0", effectiveFrom: "2026-12-01", note: "" }).rateBps).toBe(0);
    for (const rate of ["", "abc", "100", "1.234", "-1"]) expect(() => parseProposal({ rate, effectiveFrom: "2026-12-01", note: "" })).toThrow(PlatformError);
    expect(() => parseProposal({ rate: "2", effectiveFrom: "besok", note: "" })).toThrow(PlatformError);
  });

  it("reads the Jakarta date, not the UTC one", () => {
    expect(jakartaDate(new Date("2026-11-13T18:00:00Z"))).toBe("2026-11-14");
    expect(jakartaDate(new Date("2026-11-13T05:00:00Z"))).toBe("2026-11-13");
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("commission agreements against PostgreSQL", () => {
  let db: Kysely<DB>;
  let merchantId: string;
  let finance: string;
  let owner: string;
  const NOW = new Date("2026-11-13T05:00:00Z");

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const a = await createMerchantAccount(db, { businessName: "Kopi Satu", fullName: "Keuangan", email: "f@satu.test", password: "pemilik-rahasia-1" });
    const b = await createMerchantAccount(db, { businessName: "Kopi Dua", fullName: "Owner", email: "o@dua.test", password: "pemilik-rahasia-1" });
    if (!a.ok || !b.ok) throw new Error("sign-up failed");
    finance = a.userId;
    owner = b.userId;
    merchantId = a.merchantId;
  });
  afterAll(async () => {
    await db?.destroy();
  });

  const only = async () => db.selectFrom("commission_agreements").selectAll().where("merchant_id", "=", merchantId).execute();

  it("uses the platform default until an agreement applies, then the agreed rate from its date", async () => {
    expect(await effectiveRateBps(db, merchantId, "2026-11-13")).toEqual({ rateBps: 200, agreed: false });
    await proposeCommission(db, finance, merchantId, { rateBps: 150, effectiveFrom: "2026-12-01", note: null }, NOW);
    expect(await effectiveRateBps(db, merchantId, "2026-12-05")).toEqual({ rateBps: 200, agreed: false });
    const [row] = await only();
    await decideCommission(db, owner, row.id, "approved", null, NOW);
    expect(await effectiveRateBps(db, merchantId, "2026-11-30")).toEqual({ rateBps: 200, agreed: false });
    expect(await effectiveRateBps(db, merchantId, "2026-12-01")).toEqual({ rateBps: 150, agreed: true });
    const audit = await db.selectFrom("platform_audit_log").select("action").where("merchant_id", "=", merchantId).orderBy("id").execute();
    expect(audit.map((a) => a.action)).toEqual(["commission_proposed", "commission_approved"]);
  });

  it("refuses a past date, a rate over the cap, a second open proposal and a decision by the proposer", async () => {
    await expect(proposeCommission(db, finance, merchantId, { rateBps: 100, effectiveFrom: "2026-11-12", note: null }, NOW)).rejects.toThrow("mundur");
    await expect(proposeCommission(db, finance, merchantId, { rateBps: 1001, effectiveFrom: "2026-12-10", note: null }, NOW)).rejects.toThrow("batas atas");
    await proposeCommission(db, finance, merchantId, { rateBps: 100, effectiveFrom: "2026-12-10", note: null }, NOW);
    await expect(proposeCommission(db, finance, merchantId, { rateBps: 120, effectiveFrom: "2026-12-11", note: null }, NOW)).rejects.toThrow("menunggu");
    const open = (await only()).find((r) => r.status === "proposed")!;
    await expect(decideCommission(db, finance, open.id, "approved", null, NOW)).rejects.toThrow("orang lain");
    await expect(cancelCommission(db, owner, open.id, NOW)).rejects.toThrow("pengusul");
    await decideCommission(db, owner, open.id, "rejected", "terlalu rendah", NOW);
    await expect(decideCommission(db, owner, open.id, "approved", null, NOW)).rejects.toThrow("sudah diputuskan");
    expect(await effectiveRateBps(db, merchantId, "2026-12-20")).toEqual({ rateBps: 150, agreed: true });
  });

  it("lets an owner approve their own proposal and marks it as one person's decision; finance still cannot", async () => {
    await proposeCommission(db, owner, merchantId, { rateBps: 0, effectiveFrom: "2026-12-15", note: null }, NOW);
    const open = (await only()).find((r) => r.status === "proposed")!;
    await expect(decideCommission(db, owner, open.id, "approved", null, NOW)).rejects.toThrow("orang lain");
    await decideCommission(db, owner, open.id, "approved", "sepakat", NOW, true);
    const done = (await only()).find((r) => r.id === open.id)!;
    expect(done).toMatchObject({ status: "approved", rate_bps: 0, decision_note: "sepakat · satu orang", self_decided: true });
    const audit = await db.selectFrom("platform_audit_log").select("detail").where("action", "=", "commission_approved").orderBy("id", "desc").executeTakeFirstOrThrow();
    expect(audit.detail).toMatchObject({ id: open.id, selfDecided: true });
    expect(await effectiveRateBps(db, merchantId, "2026-12-20")).toEqual({ rateBps: 0, agreed: true });
  });

  it("will not approve a proposal whose date passed or whose rate now exceeds the cap, and lets the proposer withdraw", async () => {
    await proposeCommission(db, finance, merchantId, { rateBps: 300, effectiveFrom: "2026-11-14", note: null }, NOW);
    const open = (await only()).find((r) => r.status === "proposed")!;
    await expect(decideCommission(db, owner, open.id, "approved", null, new Date("2026-11-20T05:00:00Z"))).rejects.toThrow("lewat");
    await changeSetting(db, owner, "commission_cap_bps", 250);
    await expect(decideCommission(db, owner, open.id, "approved", null, NOW)).rejects.toThrow("batas atas");
    await cancelCommission(db, finance, open.id, NOW);
    expect((await only()).filter((r) => r.status === "proposed")).toHaveLength(0);
  });
});
