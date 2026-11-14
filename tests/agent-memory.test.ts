import { type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { forgetAll, listRemembered, recentTurns, rememberTurn } = await import("@/server/agent/memory");
const { scrubSlots } = await import("@/server/agent/slots");

describe("what memory keeps of an answer", () => {
  it("replaces every slot with [angka], so no figure is stored", () => {
    expect(scrubSlots("Omzet {{fact:t1.totals.net}} dari {{fact:t1.totals.orders}} pesanan.")).toBe("Omzet [angka] dari [angka] pesanan.");
    expect(scrubSlots("Tanpa slot.")).toBe("Tanpa slot.");
  });
});

describe.skipIf(!testDatabaseUrl)("agent memory against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const member: Record<string, string> = {};
  const NOW = new Date("2026-11-14T03:00:00Z");

  const addMember = async (merchantId: string, key: string) => {
    const role = await db.insertInto("roles").values({ merchant_id: merchantId, name: `Peran ${key}` }).returning("id").executeTakeFirstOrThrow();
    const user = await db.insertInto("users").values({ email: `${key}@agent.test`, full_name: key }).returning("id").executeTakeFirstOrThrow();
    member[key] = (await db.insertInto("memberships").values({ user_id: user.id, merchant_id: merchantId, role_id: role.id, status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
  };

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "mem-a");
    b = await seedMerchant(db, "mem-b");
    await addMember(a.merchantId, "ana");
    await addMember(a.merchantId, "andi");
    await addMember(b.merchantId, "budi");
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("hands back the latest turns of one member and persona, oldest first, as chat messages", async () => {
    for (let i = 1; i <= 6; i++) await rememberTurn(db, { merchantId: a.merchantId, membershipId: member.ana, persona: "keuangan", question: `tanya ${i}`, answer: `jawab ${i} [angka]` }, new Date(NOW.getTime() - (7 - i) * 60_000));
    const turns = await recentTurns(db, a.merchantId, member.ana, "keuangan", NOW);
    expect(turns.map((t) => t.content)).toEqual(["tanya 3", "jawab 3 [angka]", "tanya 4", "jawab 4 [angka]", "tanya 5", "jawab 5 [angka]", "tanya 6", "jawab 6 [angka]"].slice(0));
    expect(turns[0].role).toBe("user");
  });

  it("keeps members, personas and merchants apart", async () => {
    await rememberTurn(db, { merchantId: a.merchantId, membershipId: member.andi, persona: "keuangan", question: "milik andi", answer: "" }, NOW);
    await rememberTurn(db, { merchantId: a.merchantId, membershipId: member.ana, persona: "pajak", question: "soal pajak", answer: "x" }, NOW);
    await rememberTurn(db, { merchantId: b.merchantId, membershipId: member.budi, persona: "keuangan", question: "milik budi", answer: "" }, NOW);
    const ana1 = await recentTurns(db, a.merchantId, member.ana, "keuangan", NOW);
    expect(ana1.some((t) => t.content === "milik andi" || t.content === "soal pajak" || t.content === "milik budi")).toBe(false);
    expect((await recentTurns(db, a.merchantId, member.andi, "keuangan", NOW)).map((t) => t.content)).toEqual(["milik andi"]);
    // Another merchant's member id gives nothing here, even with the right persona.
    expect(await recentTurns(db, b.merchantId, member.ana, "keuangan", NOW)).toEqual([]);
  });

  it("does not give context older than twelve hours", async () => {
    expect(await recentTurns(db, a.merchantId, member.ana, "keuangan", new Date(NOW.getTime() + 13 * 3_600_000))).toEqual([]);
  });

  it("deletes rows older than 90 days of the same merchant when a turn is written", async () => {
    await rememberTurn(db, { merchantId: a.merchantId, membershipId: member.andi, persona: "keuangan", question: "sangat lama", answer: "" }, new Date("2026-06-01T00:00:00Z"));
    expect((await db.selectFrom("agent_memory").select("question").where("question", "=", "sangat lama").execute()).length).toBe(1);
    await rememberTurn(db, { merchantId: a.merchantId, membershipId: member.andi, persona: "keuangan", question: "baru", answer: "" }, NOW);
    expect((await db.selectFrom("agent_memory").select("question").where("question", "=", "sangat lama").execute()).length).toBe(0);
  });

  it("lists a member's own questions, newest first, and forgets only that member in that merchant", async () => {
    const list = await listRemembered(db, a.merchantId, member.ana);
    expect(list[0].question).toBe("soal pajak");
    expect(list.every((r) => r.question !== "milik andi")).toBe(true);
    expect(await forgetAll(db, a.merchantId, member.ana)).toBeGreaterThan(0);
    expect(await listRemembered(db, a.merchantId, member.ana)).toEqual([]);
    expect((await listRemembered(db, a.merchantId, member.andi)).length).toBeGreaterThan(0);
    expect((await listRemembered(db, b.merchantId, member.budi)).length).toBe(1);
  });

  it("is removed with the membership", async () => {
    await rememberTurn(db, { merchantId: b.merchantId, membershipId: member.budi, persona: "keuangan", question: "lagi", answer: "" }, NOW);
    await db.deleteFrom("memberships").where("id", "=", member.budi).execute();
    expect(await db.selectFrom("agent_memory").select("id").where("membership_id", "=", member.budi).execute()).toEqual([]);
  });
});
