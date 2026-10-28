import { sql } from "kysely";
import { inTransaction, toInt, type CrmConn, type CrmTx } from "./db";
import { CrmError } from "./errors";
import { defaultSendBy, type AutomationTrigger } from "./messaging";
import { DEFAULT_PROGRAM, LOYALTY_MODES, assertModeSwitchAllowed, ensureProgram, saveStampReward, type LoyaltyMode } from "./program";
import { automationStyleKey, ensureStyleTemplate, type AutomationStyle } from "./styles";
import { saveVoucherProgram } from "./vouchers";

/** How a programme rewards visits: points, or the stamp card (#405, ADR-075). */
export const PROGRAM_MODES = LOYALTY_MODES;
export type ProgramMode = (typeof PROGRAM_MODES)[number];

export interface StarterAutomation {
  trigger: AutomationTrigger;
  name: string;
  /** Days for "inactive"; 0 otherwise. */
  days: number;
  cooldownDays: number;
  style: AutomationStyle;
}

/**
 * What "Pakai pengaturan yang disarankan" switches on for one programme mode (#400 unit 8). The card,
 * the apply and the undo read a preset by mode, so the stamp card is a new entry here and a wider
 * CHECK in a migration, not a change to the pack.
 */
export interface StarterPreset {
  mode: ProgramMode;
  /** Stored on the run, such as "points.v1"; a changed preset gets a new version. */
  key: string;
  /** The card's line for the programme, such as "Poin: belanja Rp10.000 = 1 poin, berlaku 12 bulan". */
  programLine: string;
  /** The card's label above the dish chips. */
  rewardLine: string;
  /** The toast after the tap; {item} is the dish picked. */
  doneLine: string;
  /** The card's line while WhatsApp cannot send the automatic messages yet. */
  waitLine: string;
  /** The card's way to set the programme up by hand. */
  ownLine: string;
  /** Written to crm_programs; the columns it leaves out keep their value. */
  program: { spendPerPoint: number; pointsExpiryMonths: number; stampMinSpend?: number; stampsPerCard?: number };
  /**
   * A free dish the owner picks on the card: a catalogue reward for `pointsCost` points, or, with
   * `pointsCost` null, the hidden reward a full stamp card issues (`stamp_reward_program_id`).
   */
  reward: { pointsCost: number | null; validDays: number };
  automations: readonly StarterAutomation[];
}

export const STARTER_PRESETS: Record<ProgramMode, StarterPreset> = {
  points: {
    mode: "points",
    key: "points.v1",
    programLine: "Poin: belanja Rp10.000 = 1 poin, berlaku 12 bulan",
    rewardLine: "Hadiah 50 poin, pilih itemnya:",
    doneLine: "Program poin aktif dengan hadiah {item}.",
    waitLine: "Pesan otomatis ikut menyala dan mulai terkirim setelah WhatsApp tersambung.",
    ownLine: "Atau atur sendiri: belanja berapa untuk 1 poin, berapa lama berlaku, dan hadiah apa.",
    program: { spendPerPoint: 10_000, pointsExpiryMonths: 12 },
    reward: { pointsCost: 50, validDays: 30 },
    automations: [
      { trigger: "first_order", name: "Terima kasih setelah pesanan pertama", days: 0, cooldownDays: 0, style: "santai" },
      { trigger: "birthday", name: "Ucapan ulang tahun", days: 0, cooldownDays: 300, style: "santai" },
      { trigger: "inactive", name: "Lama tidak datang 30 hari", days: 30, cooldownDays: 60, style: "santai" },
    ],
  },
  stamps: {
    mode: "stamps",
    key: "stamps.v1",
    programLine: "Stempel: 1 stempel per pesanan mulai Rp15.000, 9 stempel gratis 1 item",
    rewardLine: "Hadiah kartu penuh, pilih itemnya:",
    doneLine: "Kartu stempel aktif dengan hadiah {item}.",
    waitLine: "Pesan otomatis menunggu WhatsApp tersambung. Stempel tetap bisa dimulai sekarang.",
    ownLine: "Atau atur sendiri: belanja minimal untuk 1 stempel, berapa stempel per kartu, dan hadiah apa.",
    program: { spendPerPoint: 10_000, pointsExpiryMonths: 12, stampMinSpend: 15_000, stampsPerCard: 9 },
    reward: { pointsCost: null, validDays: 30 },
    automations: [
      { trigger: "first_order", name: "Terima kasih setelah pesanan pertama", days: 0, cooldownDays: 0, style: "santai" },
      { trigger: "birthday", name: "Ucapan ulang tahun", days: 0, cooldownDays: 300, style: "santai" },
      { trigger: "inactive", name: "Lama tidak datang 30 hari", days: 30, cooldownDays: 60, style: "santai" },
    ],
  },
};

export function starterPreset(mode: string): StarterPreset {
  const preset = (STARTER_PRESETS as Record<string, StarterPreset | undefined>)[mode];
  if (!preset) throw new CrmError("Jenis program tidak dikenal.");
  return preset;
}

/** The programme columns a run may change, as they were before it. Null: there was no row. */
type ProgramBefore = {
  is_active: boolean;
  spend_per_point: number;
  points_expiry_months: number;
  mode: string;
  saved_at: string | null;
  /** Recorded since #405; runs from before it leave these columns as they are on undo. */
  stamp_min_spend?: number;
  stamps_per_card?: number;
  stamp_reward_program_id?: string | null;
} | null;

/** What a run made or switched on; undo reverses each entry. */
interface Applied {
  dishId: string;
  voucherProgramId: string;
  /** Automations the run created. Triggers the merchant had already set up are left alone. */
  automationIds: string[];
  /** Triggers whose style WhatsApp could not send yet when the run switched them on. */
  waitingTriggers: AutomationTrigger[];
  /** The triggers of `automationIds`, for the toast (#587 point 2). Absent on runs from before it. */
  triggers?: AutomationTrigger[];
}

export interface SetupRun {
  id: string;
  mode: ProgramMode;
  preset: string;
  createdAt: Date;
  createdBy: string | null;
  undoneAt: Date | null;
  applied: Applied;
}

export interface StarterInput {
  mode: ProgramMode;
  dishId: string;
  /** One per tap, made with the card: a double tap is one run. */
  creationKey: string;
  createdBy: string | null;
  /** The style keys WhatsApp can send now (`readyStyleKeys`); the run records which were not ready. */
  readyStyles: ReadonlySet<string>;
}

const KEY = /^[A-Za-z0-9_-]{8,80}$/;

function toRun(row: {
  id: string;
  mode: string;
  preset: string;
  created_at: Date;
  created_by: string | null;
  undone_at: Date | null;
  applied: unknown;
}): SetupRun {
  return {
    id: row.id,
    mode: row.mode as ProgramMode,
    preset: row.preset,
    createdAt: row.created_at,
    createdBy: row.created_by,
    undoneAt: row.undone_at,
    applied: row.applied as Applied,
  };
}

/** Whether the preset's reward is the hidden one a full stamp card issues, which must be on sale (T-31). */
export function rewardIsHidden(preset: { reward: { pointsCost: number | null } }): boolean {
  return preset.reward.pointsCost === null;
}

/**
 * The starter pack (#400 unit 8): the programme saved and active with the preset's numbers, one reward
 * of a free dish for points, and the preset's automatic messages, all in one transaction. Only for a
 * merchant that has not started a programme yet. A repeat with the same creation key returns the
 * first run.
 */
export async function applyStarterPack(
  db: CrmConn,
  merchantId: string,
  input: StarterInput,
  known: { dishNames: ReadonlyMap<string, string>; unavailableDishes?: ReadonlyMap<string, string> },
  now = new Date(),
): Promise<SetupRun> {
  const preset = starterPreset(input.mode);
  if (!KEY.test(input.creationKey)) throw new CrmError("Muat ulang halaman, lalu coba lagi.");
  const dishName = known.dishNames.get(input.dishId);
  if (!dishName) throw new CrmError("Item hadiah tidak ditemukan di menu. Pilih item lain.");
  return inTransaction(db, async (trx) => {
    // One apply per merchant at a time, so a double tap finds the first run.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:setup:${merchantId}`}, 0))`.execute(trx);
    const earlier = await trx
      .selectFrom("crm_setup_runs")
      .selectAll()
      .where("merchant_id", "=", merchantId)
      .where("creation_key", "=", input.creationKey)
      .executeTakeFirst();
    if (earlier) return toRun(earlier);

    const row = await trx.selectFrom("crm_programs").selectAll().where("merchant_id", "=", merchantId).executeTakeFirst();
    if (row?.saved_at) throw new CrmError("Program sudah berjalan. Ubah pengaturannya di halaman ini.");
    const before: ProgramBefore = row
      ? {
          is_active: row.is_active,
          spend_per_point: toInt(row.spend_per_point),
          points_expiry_months: row.points_expiry_months,
          mode: row.mode,
          saved_at: null,
          stamp_min_spend: toInt(row.stamp_min_spend),
          stamps_per_card: row.stamps_per_card,
          stamp_reward_program_id: row.stamp_reward_program_id,
        }
      : null;

    await ensureProgram(trx, merchantId);
    // A switch of mode is refused once any customer holds a balance, saved or not (#405, ADR-075).
    const locked = await trx.selectFrom("crm_programs").select("mode").where("merchant_id", "=", merchantId).forUpdate().executeTakeFirstOrThrow();
    if (locked.mode !== preset.mode) await assertModeSwitchAllowed(trx, merchantId, locked.mode as LoyaltyMode);

    // A full stamp card's reward is hidden and linked from the programme; a points reward is in the catalogue.
    const voucherProgramId =
      preset.reward.pointsCost === null
        ? await saveStampReward(trx, merchantId, null, input.dishId, known.dishNames, now, known.unavailableDishes)
        : await saveVoucherProgram(trx, merchantId, null, {
            name: `Gratis ${dishName}`.slice(0, 80),
            discountType: "free_dish",
            value: 0,
            maxDiscount: null,
            minSpend: 0,
            freeDishId: input.dishId,
            storeIds: null,
            channels: null,
            sharedCode: null,
            validDays: preset.reward.validDays,
            startsAt: null,
            endsAt: null,
            usageLimit: null,
            perCustomerLimit: 1,
            pointsCost: preset.reward.pointsCost,
            minTierRank: 0,
            isActive: true,
          });

    await trx
      .updateTable("crm_programs")
      .set({
        is_active: true,
        mode: preset.mode,
        spend_per_point: preset.program.spendPerPoint,
        points_expiry_months: preset.program.pointsExpiryMonths,
        ...(preset.program.stampMinSpend !== undefined ? { stamp_min_spend: preset.program.stampMinSpend } : {}),
        ...(preset.program.stampsPerCard !== undefined ? { stamps_per_card: preset.program.stampsPerCard } : {}),
        ...(preset.reward.pointsCost === null ? { stamp_reward_program_id: voucherProgramId } : {}),
        saved_at: now,
        updated_at: now,
      })
      .where("merchant_id", "=", merchantId)
      .execute();

    const existing = new Set(
      (await trx.selectFrom("crm_automations").select("trigger").where("merchant_id", "=", merchantId).execute()).map((r) => r.trigger),
    );
    const automationIds: string[] = [];
    const triggers: AutomationTrigger[] = [];
    const waitingTriggers: AutomationTrigger[] = [];
    for (const auto of preset.automations) {
      if (existing.has(auto.trigger)) continue;
      const styleKey = automationStyleKey(auto.trigger, auto.style);
      // Switched on even before WhatsApp can send its style (#544 point 4): it queues nothing until a
      // sender is set up (`fire`), and the owner does not have to come back to switch it on.
      if (!input.readyStyles.has(styleKey)) waitingTriggers.push(auto.trigger);
      const template = await ensureStyleTemplate(trx, merchantId, styleKey);
      const created = await trx
        .insertInto("crm_automations")
        .values({
          merchant_id: merchantId,
          name: auto.name,
          trigger: auto.trigger,
          days: auto.days,
          template_id: template.id,
          voucher_program_id: null,
          cooldown_days: auto.cooldownDays,
          is_active: true,
          send_by: await defaultSendBy(trx, merchantId),
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      automationIds.push(created.id);
      triggers.push(auto.trigger);
    }

    const applied: Applied = { dishId: input.dishId, voucherProgramId, automationIds, waitingTriggers, triggers };
    const run = await trx
      .insertInto("crm_setup_runs")
      .values({
        merchant_id: merchantId,
        creation_key: input.creationKey,
        mode: preset.mode,
        preset: preset.key,
        before: JSON.stringify(before),
        applied: JSON.stringify(applied),
        created_by: input.createdBy,
        created_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toRun(run);
  });
}

/**
 * "Batalkan" on a run, from the toast or from Riwayat: the programme goes back to what the run
 * recorded, and what the run made is deleted, or switched off once it was used (a voucher issued, a
 * message queued), so history keeps pointing at it. Undoing twice changes nothing.
 */
export async function undoSetupRun(db: CrmConn, merchantId: string, runId: string, undoneBy: string | null, now = new Date()): Promise<SetupRun> {
  return inTransaction(db, async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:setup:${merchantId}`}, 0))`.execute(trx);
    const row = await trx.selectFrom("crm_setup_runs").selectAll().where("merchant_id", "=", merchantId).where("id", "=", runId).forUpdate().executeTakeFirst();
    if (!row) throw new CrmError("Pengaturan ini tidak ditemukan.", "not_found");
    if (row.undone_at) return toRun(row);
    const applied = row.applied as unknown as Applied;
    const before = row.before as unknown as ProgramBefore;

    await restoreProgram(trx, merchantId, before, now);
    for (const id of applied.automationIds) await removeOrSwitchOffAutomation(trx, merchantId, id);
    await removeOrSwitchOffVoucherProgram(trx, merchantId, applied.voucherProgramId, now);

    const undone = await trx
      .updateTable("crm_setup_runs")
      .set({ undone_at: now, undone_by: undoneBy })
      .where("merchant_id", "=", merchantId)
      .where("id", "=", runId)
      .returningAll()
      .executeTakeFirstOrThrow();
    return toRun(undone);
  });
}

async function restoreProgram(trx: CrmTx, merchantId: string, before: ProgramBefore, now: Date) {
  // The row stays: points earned meanwhile keep their programme. Without saved_at, guest pages stop
  // offering points, as before the run (ADR-035).
  const columns: NonNullable<ProgramBefore> = before ?? {
    is_active: DEFAULT_PROGRAM.isActive,
    spend_per_point: DEFAULT_PROGRAM.spendPerPoint,
    points_expiry_months: DEFAULT_PROGRAM.pointsExpiryMonths,
    mode: PROGRAM_MODES[0],
    saved_at: null,
    stamp_min_spend: DEFAULT_PROGRAM.stampMinSpend,
    stamps_per_card: DEFAULT_PROGRAM.stampsPerCard,
    stamp_reward_program_id: DEFAULT_PROGRAM.stampRewardProgramId,
  };
  // Going back to the other mode follows the switch rule: refused once any customer holds a balance
  // earned since (#405, ADR-075).
  const current = await trx.selectFrom("crm_programs").select("mode").where("merchant_id", "=", merchantId).forUpdate().executeTakeFirstOrThrow();
  if (current.mode !== columns.mode) await assertModeSwitchAllowed(trx, merchantId, current.mode as LoyaltyMode);
  await trx
    .updateTable("crm_programs")
    .set({
      is_active: columns.is_active,
      spend_per_point: columns.spend_per_point,
      points_expiry_months: columns.points_expiry_months,
      mode: columns.mode,
      ...(columns.stamp_min_spend !== undefined ? { stamp_min_spend: columns.stamp_min_spend } : {}),
      ...(columns.stamps_per_card !== undefined ? { stamps_per_card: columns.stamps_per_card } : {}),
      ...(columns.stamp_reward_program_id !== undefined ? { stamp_reward_program_id: columns.stamp_reward_program_id } : {}),
      saved_at: null,
      updated_at: now,
    })
    .where("merchant_id", "=", merchantId)
    .execute();
}

async function removeOrSwitchOffAutomation(trx: CrmTx, merchantId: string, id: string) {
  const used = await trx.selectFrom("crm_messages").select("id").where("merchant_id", "=", merchantId).where("automation_id", "=", id).limit(1).executeTakeFirst();
  if (used) {
    await trx.updateTable("crm_automations").set({ is_active: false }).where("merchant_id", "=", merchantId).where("id", "=", id).execute();
  } else {
    await trx.deleteFrom("crm_automations").where("merchant_id", "=", merchantId).where("id", "=", id).execute();
  }
}

async function removeOrSwitchOffVoucherProgram(trx: CrmTx, merchantId: string, id: string, now: Date) {
  const used = await trx.selectFrom("crm_vouchers").select("id").where("merchant_id", "=", merchantId).where("program_id", "=", id).limit(1).executeTakeFirst();
  const named = await trx
    .selectFrom("crm_automations")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("voucher_program_id", "=", id)
    .limit(1)
    .executeTakeFirst();
  if (used || named) {
    await trx.updateTable("crm_voucher_programs").set({ is_active: false, updated_at: now }).where("merchant_id", "=", merchantId).where("id", "=", id).execute();
  } else {
    await trx.deleteFrom("crm_voucher_programs").where("merchant_id", "=", merchantId).where("id", "=", id).execute();
  }
}

/** The merchant's runs, newest first, for Riwayat. */
export async function listSetupRuns(db: CrmConn, merchantId: string, limit = 5): Promise<SetupRun[]> {
  const rows = await db.selectFrom("crm_setup_runs").selectAll().where("merchant_id", "=", merchantId).orderBy("created_at", "desc").orderBy("id", "desc").limit(limit).execute();
  return rows.map(toRun);
}

/** The programme's mode, or the first mode before there is a row. */
export async function programMode(db: CrmConn, merchantId: string): Promise<ProgramMode> {
  const row = await db.selectFrom("crm_programs").select("mode").where("merchant_id", "=", merchantId).executeTakeFirst();
  return (PROGRAM_MODES as readonly string[]).includes(row?.mode ?? "") ? (row!.mode as ProgramMode) : PROGRAM_MODES[0];
}

/** How many dishes the card offers as chips before "Item lain…": three, so a small cafe's menu fits (#587 point 8). */
export const STARTER_QUICK_PICKS = 3;

/** The automatic messages the pack would switch on: the preset's, less the triggers the merchant already has. */
export async function starterNewTriggers(db: CrmConn, merchantId: string, preset: StarterPreset): Promise<AutomationTrigger[]> {
  const existing = new Set((await db.selectFrom("crm_automations").select("trigger").where("merchant_id", "=", merchantId).execute()).map((r) => r.trigger));
  return preset.automations.map((a) => a.trigger).filter((t) => !existing.has(t));
}

/**
 * The merchant's most ordered dishes of the last 90 days, most first, for the card's reward chips. The
 * owner still picks; the first one is only what the card shows selected.
 */
export async function popularDishIds(db: CrmConn, merchantId: string, now: Date, limit = STARTER_QUICK_PICKS): Promise<string[]> {
  const rows = await db
    .selectFrom("crm_order_items as i")
    .innerJoin("crm_orders as o", "o.id", "i.crm_order_id")
    .select(["i.dish_id", sql<string>`sum(i.qty)`.as("n")])
    .where("o.merchant_id", "=", merchantId)
    .where("i.depth", "=", 0)
    .where("o.ordered_at", ">=", new Date(now.getTime() - 90 * 86_400_000))
    .groupBy("i.dish_id")
    .orderBy("n", "desc")
    .orderBy("i.dish_id")
    .limit(limit)
    .execute();
  return rows.map((r) => r.dish_id);
}
