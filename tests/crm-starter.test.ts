import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { identifyCustomer } from "@/server/crm/customers";
import { PROGRAM_MODE_LOCKED, readProgram, readSavedProgram } from "@/server/crm/program";
import { PROGRAM_MODES, STARTER_PRESETS, applyStarterPack, listSetupRuns, popularDishIds, starterNewTriggers, undoSetupRun } from "@/server/crm/starter";
import { MESSAGE_STYLES, automationStyleKey, findStyle } from "@/server/crm/styles";
import { issueVoucher } from "@/server/crm/vouchers";
import { inTransaction } from "@/server/crm/db";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const ROOT = process.cwd();
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
/** The latest migration that widened the mode CHECKs: 0091 added stamps (#405). */
const MIGRATION = read("db/migrations/0091_crm_stamp_card.sql");
const CRM_UI = "src/app/admin/(app)/m/[merchant]/crm";

describe("starter presets (#400 unit 8)", () => {
  it("has one preset per programme mode, and the migration allows exactly those modes", () => {
    expect(Object.keys(STARTER_PRESETS).sort()).toEqual([...PROGRAM_MODES].sort());
    for (const [mode, preset] of Object.entries(STARTER_PRESETS)) {
      expect(preset.mode).toBe(mode);
      // The crm_setup_runs.preset CHECK.
      expect(preset.key).toMatch(/^[a-z_]{1,20}\.v[0-9]{1,3}$/);
      expect(preset.doneLine).toContain("{item}");
    }
    const modes = PROGRAM_MODES.map((m) => `'${m}'`).join(", ");
    expect(MIGRATION).toContain(`crm_programs_mode_check CHECK (mode IN (${modes}))`);
    expect(MIGRATION).toContain(`crm_setup_runs_mode_check CHECK (mode IN (${modes}))`);
  });

  it("sends each automatic message in a style from the catalogue", () => {
    for (const preset of Object.values(STARTER_PRESETS)) {
      expect(preset.automations.map((a) => a.trigger).sort()).toEqual(["birthday", "first_order", "inactive"]);
      for (const auto of preset.automations) expect(findStyle(automationStyleKey(auto.trigger, auto.style)), auto.trigger).not.toBeNull();
      expect(preset.automations.find((a) => a.trigger === "inactive")!.days).toBe(30);
    }
    expect(MESSAGE_STYLES.length).toBeGreaterThan(0);
  });

  it("keeps the card, its loader, its actions, apply and undo free of any one mode", () => {
    // Stamp mode (#405) is a new preset and a wider CHECK: nothing else may name points.
    for (const file of [`${CRM_UI}/_ui/StarterPack.tsx`, `${CRM_UI}/_lib/starter.ts`, `${CRM_UI}/starter-actions.ts`]) {
      expect(read(file), file).not.toMatch(/poin|"points"|STARTER_PRESETS\.points/i);
    }
    const server = read("src/server/crm/starter.ts");
    const body = server.slice(server.indexOf("export async function applyStarterPack"), server.indexOf("/** The merchant's runs"));
    expect(body.length).toBeGreaterThan(1000);
    expect(body).not.toMatch(/"points"|STARTER_PRESETS\.points/);
  });
});

describe.skipIf(!testDatabaseUrl)("starter pack against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let other: Menu;
  const NOW = new Date("2026-10-19T03:00:00Z");
  /** The second apply comes later than the first, as it does for a person: Riwayat lists the newest first. */
  const LATER = new Date(NOW.getTime() + 60_000);
  const preset = STARTER_PRESETS.points;
  const allReady = new Set(MESSAGE_STYLES.map((s) => s.key));
  const names = (m: Menu) => ({ dishNames: new Map(Object.entries(m.dishes).map(([name, d]) => [d.id, name])) });
  const input = (m: Menu, key: string, readyStyles: ReadonlySet<string> = allReady) => ({
    mode: preset.mode,
    dishId: m.dishes["Kopi Susu"].id,
    creationKey: key,
    createdBy: null,
    readyStyles,
  });

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
  });
  afterAll(async () => {
    await db?.destroy();
  });

  const fresh = async (slug: string) => seedMerchant(db, slug);
  const counts = async (merchantId: string) => ({
    automations: (await crm.selectFrom("crm_automations").select(["trigger", "is_active"]).where("merchant_id", "=", merchantId).orderBy("trigger").execute()),
    rewards: (await crm.selectFrom("crm_voucher_programs").select(["name", "points_cost", "free_dish_id", "is_active"]).where("merchant_id", "=", merchantId).execute()),
  });

  it("switches on the programme, one reward and three automatic messages in one tap, once per creation key", async () => {
    menu = await fresh("starter-a");
    other = await fresh("starter-b");
    const first = await applyStarterPack(crm, menu.merchantId, input(menu, "starter-key-0001"), names(menu), NOW);
    const again = await applyStarterPack(crm, menu.merchantId, input(menu, "starter-key-0001"), names(menu), NOW);
    expect(again.id).toBe(first.id);
    expect(await readSavedProgram(crm, menu.merchantId)).toMatchObject({ isActive: true, spendPerPoint: 10_000, pointsExpiryMonths: 12 });
    const after = await counts(menu.merchantId);
    expect(after.rewards).toEqual([{ name: "Gratis Kopi Susu", points_cost: 50, free_dish_id: menu.dishes["Kopi Susu"].id, is_active: true }]);
    expect(after.automations).toEqual([
      { trigger: "birthday", is_active: true },
      { trigger: "first_order", is_active: true },
      { trigger: "inactive", is_active: true },
    ]);
    // The other merchant is untouched.
    expect(await readSavedProgram(crm, other.merchantId)).toBeNull();
    expect((await counts(other.merchantId)).rewards).toEqual([]);
    // A second tap with a new key finds the programme already running.
    await expect(applyStarterPack(crm, menu.merchantId, input(menu, "starter-key-0002"), names(menu), NOW)).rejects.toThrow(/sudah berjalan/);
    // A dish from another merchant's menu is refused.
    await expect(
      applyStarterPack(crm, other.merchantId, { ...input(other, "starter-key-0003"), dishId: menu.dishes["Kopi Susu"].id }, names(other), NOW),
    ).rejects.toThrow(/tidak ditemukan/);
  });

  it("undoes to the state before: nothing used is deleted, and undoing twice changes nothing", async () => {
    const [run] = await listSetupRuns(crm, menu.merchantId);
    // Another merchant cannot undo it.
    await expect(undoSetupRun(crm, other.merchantId, run.id, null, NOW)).rejects.toThrow(/tidak ditemukan/);
    const undone = await undoSetupRun(crm, menu.merchantId, run.id, null, NOW);
    expect(undone.undoneAt).not.toBeNull();
    expect(await readSavedProgram(crm, menu.merchantId)).toBeNull();
    expect(await counts(menu.merchantId)).toEqual({ automations: [], rewards: [] });
    expect((await undoSetupRun(crm, menu.merchantId, run.id, null, NOW)).undoneAt).toEqual(undone.undoneAt);
    // With the programme undone, the pack can be applied again.
    await applyStarterPack(crm, menu.merchantId, input(menu, "starter-key-0004"), names(menu), LATER);
    expect(await readSavedProgram(crm, menu.merchantId)).not.toBeNull();
  });

  it("switches off instead of deleting what was used before the undo", async () => {
    const [run] = await listSetupRuns(crm, menu.merchantId);
    expect(run.undoneAt).toBeNull();
    await applyOrderSnapshot(crm, orderSnapshot(menu, { phone: "081380000001", name: "Rina", lines: [{ dish: "Kopi Susu" }], at: NOW }), NOW, { rewardOnSale: ALWAYS_ON_SALE });
    const customerId = (await identifyCustomer(crm, menu.merchantId, { phone: "081380000001" }, NOW))!.customerId;
    await inTransaction(crm, (trx) => issueVoucher(trx, { merchantId: menu.merchantId, programId: run.applied.voucherProgramId, customerId, reason: "reward", now: NOW }));
    const automation = await crm.selectFrom("crm_automations").select(["id", "template_id"]).where("id", "=", run.applied.automationIds[0]).executeTakeFirstOrThrow();
    await crm
      .insertInto("crm_messages")
      .values({
        merchant_id: menu.merchantId,
        customer_id: customerId,
        automation_id: automation.id,
        template_id: automation.template_id,
        channel: "whatsapp",
        purpose: "transactional",
        dedupe_key: "starter-test",
      })
      .execute();
    await undoSetupRun(crm, menu.merchantId, run.id, null, LATER);
    const after = await counts(menu.merchantId);
    expect(after.rewards).toEqual([expect.objectContaining({ is_active: false })]);
    expect(after.automations).toEqual([expect.objectContaining({ is_active: false })]);
  });

  it("switches automatic messages on even while WhatsApp cannot send their style (#544), and keeps a merchant's own automation", async () => {
    const waiting = await fresh("starter-c");
    const run = await applyStarterPack(crm, waiting.merchantId, input(waiting, "starter-key-0005", new Set()), names(waiting), NOW);
    expect(run.applied.automationIds).toHaveLength(3);
    expect(run.applied.waitingTriggers.sort()).toEqual(["birthday", "first_order", "inactive"]);
    expect((await counts(waiting.merchantId)).automations.map((a) => a.is_active)).toEqual([true, true, true]);
    expect(await readSavedProgram(crm, waiting.merchantId)).not.toBeNull();
    await undoSetupRun(crm, waiting.merchantId, run.id, null, NOW);

    // The merchant's own birthday automation stays as it is, and undo leaves it alone.
    const template = await crm
      .insertInto("crm_message_templates")
      .values({ merchant_id: waiting.merchantId, name: "Ultah", channel: "whatsapp", purpose: "marketing", body: "Selamat ulang tahun dari {{cabang}}." })
      .returning("id")
      .executeTakeFirstOrThrow();
    await crm
      .insertInto("crm_automations")
      .values({ merchant_id: waiting.merchantId, name: "Ultah sendiri", trigger: "birthday", template_id: template.id, is_active: false })
      .execute();
    expect(await starterNewTriggers(crm, waiting.merchantId, STARTER_PRESETS.points)).toEqual(["first_order", "inactive"]);
    const second = await applyStarterPack(crm, waiting.merchantId, input(waiting, "starter-key-0006"), names(waiting), NOW);
    expect(second.applied.automationIds).toHaveLength(2);
    // The toast names only the two the tap switched on (#587 point 2).
    expect(second.applied.triggers).toEqual(["first_order", "inactive"]);
    await undoSetupRun(crm, waiting.merchantId, second.id, null, NOW);
    expect((await counts(waiting.merchantId)).automations).toEqual([{ trigger: "birthday", is_active: false }]);
  });

  it("offers the merchant's own most ordered dishes first", async () => {
    const shop = await fresh("starter-d");
    for (const [i, dish] of (["Croissant", "Croissant", "Americano"] as const).entries()) {
      const at = new Date(NOW.getTime() - (i + 1) * 86_400_000);
      await applyOrderSnapshot(crm, orderSnapshot(shop, { phone: `08139000000${i}`, name: "Tamu", lines: [{ dish }], at }), at, { rewardOnSale: ALWAYS_ON_SALE });
    }
    expect(await popularDishIds(crm, shop.merchantId, NOW)).toEqual([shop.dishes["Croissant"].id, shop.dishes["Americano"].id]);
    expect(await popularDishIds(crm, other.merchantId, NOW)).toEqual([]);
  });

  describe("the stamp preset (#405 unit 5)", () => {
    const stampInput = (m: Menu, key: string) => ({ ...input(m, key), mode: STARTER_PRESETS.stamps.mode });

    it("switches on stamp mode with a hidden free-item card reward, and undoes it to points mode", async () => {
      const m = await fresh("starter-stempel");
      const run = await applyStarterPack(crm, m.merchantId, stampInput(m, "starter-stamp-0001"), names(m), NOW);
      expect(run.mode).toBe("stamps");
      expect(run.preset).toBe("stamps.v1");
      const program = await readSavedProgram(crm, m.merchantId);
      expect(program).toMatchObject({ mode: "stamps", isActive: true, stampMinSpend: 15_000, stampsPerCard: 9 });
      const reward = await crm
        .selectFrom("crm_voucher_programs")
        .select(["id", "points_cost", "free_dish_id", "is_one_off", "is_active"])
        .where("merchant_id", "=", m.merchantId)
        .executeTakeFirstOrThrow();
      expect(reward).toEqual({ id: program!.stampRewardProgramId, points_cost: null, free_dish_id: m.dishes["Kopi Susu"].id, is_one_off: true, is_active: true });

      await undoSetupRun(crm, m.merchantId, run.id, null, LATER);
      expect(await readSavedProgram(crm, m.merchantId)).toBeNull();
      expect(await readProgram(crm, m.merchantId)).toMatchObject({ mode: "points", stampRewardProgramId: null });
      expect((await counts(m.merchantId)).rewards).toEqual([]);
    });

    it("refuses the stamp preset once a customer holds points, though the programme was never saved (PM CRM, 22:49)", async () => {
      const m = await fresh("starter-stempel-terkunci");
      const phone = "081299970001";
      await applyOrderSnapshot(crm, orderSnapshot(m, { phone, lines: [{ dish: "Kopi Susu", qty: 2 }], at: NOW }), NOW, { rewardOnSale: ALWAYS_ON_SALE });
      const customerId = (await identifyCustomer(crm, m.merchantId, { phone }, NOW))!.customerId;
      await expect(applyStarterPack(crm, m.merchantId, stampInput(m, "starter-stamp-locked"), names(m), NOW)).rejects.toThrow(PROGRAM_MODE_LOCKED);
      const after = await crm.selectFrom("crm_customers").select("points_balance").where("id", "=", customerId).executeTakeFirstOrThrow();
      expect(Number(after.points_balance)).toBe(5);
      expect(await readProgram(crm, m.merchantId)).toMatchObject({ mode: "points" });
      expect(await listSetupRuns(crm, m.merchantId)).toEqual([]);
    });

    it("leaves the points preset in points mode with a catalogue reward (reverse case)", async () => {
      const m = await fresh("starter-poin-tetap");
      await applyStarterPack(crm, m.merchantId, input(m, "starter-points-0001"), names(m), NOW);
      expect(await readSavedProgram(crm, m.merchantId)).toMatchObject({ mode: "points", stampRewardProgramId: null });
      expect((await counts(m.merchantId)).rewards).toEqual([{ name: "Gratis Kopi Susu", points_cost: 50, free_dish_id: m.dishes["Kopi Susu"].id, is_active: true }]);
    });
  });
});

describe("the starter pack names its automatic messages (#587 point 2)", () => {
  it("says on the card and in the toast which WhatsApp messages the tap switches on", async () => {
    const { starterMessagesDone, starterMessagesPlan } = await import("@/lib/crm/starter-copy");
    const triggers = STARTER_PRESETS.stamps.automations.map((a) => a.trigger);
    expect(`Kartu stempel aktif dengan hadiah Americano. ${starterMessagesDone(triggers)}`).toBe(
      "Kartu stempel aktif dengan hadiah Americano. 3 pesan otomatis dinyalakan: pesanan pertama, ulang tahun, lama tidak datang.",
    );
    expect(starterMessagesPlan(triggers)).toBe("Juga menyalakan 3 pesan WhatsApp otomatis: pesanan pertama, ulang tahun, lama tidak datang.");
    // A merchant who already set up two of them gets only the one the tap adds.
    expect(starterMessagesDone(["inactive"])).toBe("1 pesan otomatis dinyalakan: lama tidak datang.");
    expect(starterMessagesDone([])).toBeNull();
    expect(starterMessagesPlan([])).toBeNull();
  });

  it("puts a Matikan link to the switches in the toast, and the card line on the card", () => {
    const card = read(`${CRM_UI}/_ui/StarterPack.tsx`);
    expect(card).toContain("starterMessagesDone(result.triggers");
    expect(card).toMatch(/<Link href=\{messagesHref\}>Matikan<\/Link>/);
    expect(card).toContain("/crm/messages#pesan-otomatis");
    expect(card).toContain("card.messagesLine");
    expect(read(`${CRM_UI}/messages/page.tsx`)).toContain('id="pesan-otomatis"');
    expect(read(`${CRM_UI}/starter-actions.ts`)).toContain("run.applied.triggers");
  });

  it("offers three dishes before Item lain…, so a three-item cafe sees Kopi Susu (#587 point 8)", () => {
    expect(read(`${CRM_UI}/_lib/starter.ts`)).toContain("picks.length < STARTER_QUICK_PICKS");
  });
});
