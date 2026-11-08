import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import type { Interpreter } from "@/server/robot/reading";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { ReaderError, TRIALS_PER_DAY, chargeTrial, describeReading, runTrial, trialsLeft } = await import("@/server/robot/trial");

/* The Kak Servi test tab (ROB-04, ADR-107). Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test */
describe.skipIf(!testDatabaseUrl)("Kak Servi test tab against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const NOON = new Date("2026-11-07T05:00:00Z");

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "trial-a");
    b = await seedMerchant(db, "trial-b");
  });
  afterAll(async () => {
    await db.destroy();
  });

  const dishOf = (m: Menu) => Object.values(m.dishes)[0]!.id;
  const reading = (m: Menu): Interpreter => async () => ({ kind: "order", mode: "replace", lines: [{ dishId: dishOf(m), qty: 2, note: "es sedikit", options: [] }], unmatched: ["boba"], usage: { input: 120, output: 9 } });

  it("lets fifty tries through a day, however many arrive at once, and a new day starts again", async () => {
    const results = await Promise.all(Array.from({ length: TRIALS_PER_DAY + 10 }, () => chargeTrial(db, b.merchantId, NOON)));
    expect(results.filter(Boolean)).toHaveLength(TRIALS_PER_DAY);
    expect(await trialsLeft(db, b.merchantId, NOON)).toBe(0);
    expect(await chargeTrial(db, b.merchantId, NOON)).toBe(false);
    // 17:00 UTC is already the next day in Jakarta.
    expect(await chargeTrial(db, b.merchantId, new Date("2026-11-07T17:00:00Z"))).toBe(true);
    expect(await trialsLeft(db, a.merchantId, NOON)).toBe(TRIALS_PER_DAY);
  });

  it("reads a message with the reader, names the dishes from the menu, and spends no guest quota", async () => {
    const result = await runTrial(db, a.merchantId, a.storeIds[0]!, "  kopi susu dua es sedikit, boba  ", reading(a), NOON);
    expect(result).toMatchObject({ verdict: "order", mode: "replace", unmatched: ["boba"], usage: { input: 120, output: 9 } });
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({ qty: 2, note: "es sedikit", options: 0 });
    expect(result.lines[0]!.name).not.toBe("(tidak ada di menu)");
    expect(await trialsLeft(db, a.merchantId, NOON)).toBe(TRIALS_PER_DAY - 1);
    expect(await db.selectFrom("wa_ai_quota").select("merchant_id").where("merchant_id", "=", a.merchantId).execute()).toEqual([]);
    expect(await db.selectFrom("orders").select("id").where("merchant_id", "=", a.merchantId).execute()).toEqual([]);
  });

  it("refuses an empty or long message and another merchant's branch before it counts a try", async () => {
    const before = await trialsLeft(db, a.merchantId, NOON);
    for (const bad of ["", "   ", "x".repeat(501), null]) await expect(runTrial(db, a.merchantId, a.storeIds[0]!, bad, reading(a), NOON)).rejects.toMatchObject({ field: "text" });
    await expect(runTrial(db, a.merchantId, b.storeIds[0]!, "kopi", reading(a), NOON)).rejects.toThrow("Cabang tidak ditemukan.");
    expect(await trialsLeft(db, a.merchantId, NOON)).toBe(before);
  });

  it("gives the try back when the model fails", async () => {
    const before = await trialsLeft(db, a.merchantId, NOON);
    const broken: Interpreter = async () => {
      throw new Error("timeout");
    };
    await expect(runTrial(db, a.merchantId, a.storeIds[0]!, "kopi", broken, NOON)).rejects.toBeInstanceOf(ReaderError);
    expect(await trialsLeft(db, a.merchantId, NOON)).toBe(before);
  });

  it("gives the try back and passes a menu database error on as it is, not as a model failure", async () => {
    const before = await trialsLeft(db, a.merchantId, NOON);
    let selects = 0;
    // The first select is the branch check; the second is the menu load.
    const flaky = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "selectFrom" && ++selects === 2) throw new Error("db down");
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const error = await runTrial(flaky, a.merchantId, a.storeIds[0]!, "kopi", reading(a), NOON).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ReaderError);
    expect(await trialsLeft(db, a.merchantId, NOON)).toBe(before);
  });
});

describe("describing a reading", () => {
  const catalog = { dishes: new Map([["d1", { name: "Kopi Susu" }]]) } as never;
  it("labels an intent and an unclear reading in words, and keeps the unmatched parts", () => {
    expect(describeReading({ kind: "intent", intent: "ask_staff" }, catalog)).toMatchObject({ verdict: "intent", intent: "Minta staf", lines: [] });
    expect(describeReading({ kind: "unclear", unmatched: ["boba"], usage: { input: 1, output: 1 } }, catalog)).toMatchObject({ verdict: "unclear", unmatched: ["boba"], usage: { input: 1, output: 1 } });
    expect(describeReading({ kind: "remove", dishIds: ["d1", "zz"], unmatched: ["boba"] }, catalog)).toEqual({ verdict: "remove", removed: ["Kopi Susu", "(tidak ada di menu)"], lines: [], unmatched: ["boba"], usage: null });
    expect(describeReading({ kind: "order", mode: "add", lines: [{ dishId: "d1", qty: 1, note: null, options: [] }] }, catalog).lines[0]).toEqual({ name: "Kopi Susu", qty: 1, note: null, options: 0 });
  });
});
