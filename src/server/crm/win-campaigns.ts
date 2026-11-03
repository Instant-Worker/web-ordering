import { randomInt } from "node:crypto";
import { sql } from "kysely";
import type { OrderSnapshot, OrderSource } from "./contracts";
import { identifyCustomer, type ContactInput } from "./customers";
import { ERASED_NUMBER_MESSAGE, isPhoneErased } from "./erased-identities";
import { normalizePhone } from "./contact";
import { inTransaction, toInt, type CrmConn, type CrmTx } from "./db";
import { CrmError } from "./errors";
import { addMonths, creditPoints } from "./points";
import { ensureProgram } from "./program";
import { checkKnownIds, programInScope, type StoreScope } from "./scope";
import { getVoucherProgram, issueVoucher, type VoucherProgram } from "./vouchers";

/**
 * Self-order prize campaigns (ADR-048): after a paid self order that meets the condition, the guest
 * plays once, either seeing the result at once (direct) or by scratching a card (scratch). The server
 * draws, records the draw once per order, and pays a win through the existing voucher and points
 * ledgers. A win for a guest who gave no phone or email waits until they give one.
 */

export const WIN_KINDS = ["direct", "scratch"] as const;
export const WIN_CONDITIONS = ["min_spend", "dish"] as const;
export const WIN_PRIZES = ["voucher", "points"] as const;
export type WinKind = (typeof WIN_KINDS)[number];
export type WinCondition = (typeof WIN_CONDITIONS)[number];
export type WinPrize = (typeof WIN_PRIZES)[number];

/**
 * Orders the guest placed on their own phone. Counter, kiosk and aggregator orders do not play, nor does an
 * order from WhatsApp: its number is not proven (ADR-090), so it cannot win a prize.
 */
export const SELF_ORDER_SOURCES: readonly OrderSource[] = ["web", "qr_table"];
/** How long after it was placed a paid order can still play, so an old order cannot join a later campaign. */
export const DRAW_WINDOW_HOURS = 24;
/** Chance is stored in basis points: 10 000 is certain, 2 500 is 25%. */
export const CHANCE_SCALE = 10_000;

/** A whole number in [0, max). The server uses crypto randomness; tests pass their own. */
export type Roll = (max: number) => number;
export const cryptoRoll: Roll = (max) => randomInt(max);

export function rollWins(chanceBp: number, roll: Roll = cryptoRoll): boolean {
  const value = roll(CHANCE_SCALE);
  if (!Number.isInteger(value) || value < 0 || value >= CHANCE_SCALE) throw new Error("Roll out of range.");
  return value < chanceBp;
}

/** "25", "12,5" or "0.25" percent as basis points, without floating point. Null when it is not a percentage. */
export function chancePercentToBp(raw: string): number | null {
  const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(raw.trim().replace(/\s*%$/, ""));
  if (!match) return null;
  const bp = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return bp >= 1 && bp <= CHANCE_SCALE ? bp : null;
}

export function bpToPercentText(bp: number): string {
  const whole = Math.floor(bp / 100);
  const frac = bp % 100;
  return frac === 0 ? String(whole) : `${whole},${String(frac).padStart(2, "0").replace(/0$/, "")}`;
}

export interface WinCampaign {
  id: string;
  name: string;
  kind: WinKind;
  startsAt: Date;
  endsAt: Date;
  storeIds: string[] | null;
  conditionType: WinCondition;
  minSpend: number;
  conditionDishId: string | null;
  prizeType: WinPrize;
  voucherProgramId: string | null;
  prizePoints: number | null;
  quotaTotal: number;
  prizesWon: number;
  winChanceBp: number;
  isActive: boolean;
}

export type WinCampaignInput = Omit<WinCampaign, "id" | "prizesWon">;

type CampaignRow = {
  id: string;
  name: string;
  kind: string;
  starts_at: Date;
  ends_at: Date;
  store_ids: string[] | null;
  condition_type: string;
  min_spend: string | number;
  condition_dish_id: string | null;
  prize_type: string;
  voucher_program_id: string | null;
  prize_points: number | null;
  quota_total: number;
  prizes_won: number;
  win_chance_bp: number;
  is_active: boolean;
};

function toCampaign(row: CampaignRow): WinCampaign {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as WinKind,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    storeIds: row.store_ids,
    conditionType: row.condition_type as WinCondition,
    minSpend: toInt(row.min_spend),
    conditionDishId: row.condition_dish_id,
    prizeType: row.prize_type as WinPrize,
    voucherProgramId: row.voucher_program_id,
    prizePoints: row.prize_points,
    quotaTotal: row.quota_total,
    prizesWon: row.prizes_won,
    winChanceBp: row.win_chance_bp,
    isActive: row.is_active,
  };
}

export function validateWinCampaign(input: WinCampaignInput): void {
  const name = input.name.trim();
  if (!name || name.length > 80) throw new CrmError("Nama kartu gosok & hadiah wajib diisi, maksimal 80 karakter.");
  if (!(WIN_KINDS as readonly string[]).includes(input.kind)) throw new CrmError("Pilih jenis kartu gosok & hadiah.");
  if (!(WIN_CONDITIONS as readonly string[]).includes(input.conditionType)) throw new CrmError("Pilih syarat pesanan.");
  if (!(WIN_PRIZES as readonly string[]).includes(input.prizeType)) throw new CrmError("Pilih jenis hadiah.");
  if (!(input.startsAt instanceof Date) || !(input.endsAt instanceof Date) || Number.isNaN(input.startsAt.getTime()) || Number.isNaN(input.endsAt.getTime())) {
    throw new CrmError("Isi tanggal mulai dan selesai.");
  }
  if (input.startsAt >= input.endsAt) throw new CrmError("Tanggal selesai harus setelah tanggal mulai.");
  if (input.conditionType === "min_spend" && !(Number.isSafeInteger(input.minSpend) && input.minSpend > 0)) {
    throw new CrmError("Minimal belanja harus lebih dari Rp0.");
  }
  if (input.conditionType === "dish" && !input.conditionDishId) throw new CrmError("Pilih menu yang harus dipesan.");
  if (input.prizeType === "voucher" && !input.voucherProgramId) throw new CrmError("Pilih voucher hadiahnya.");
  if (input.prizeType === "points" && !(Number.isInteger(input.prizePoints) && input.prizePoints! >= 1 && input.prizePoints! <= 1_000_000)) {
    throw new CrmError("Poin hadiah harus angka bulat 1 sampai 1.000.000.");
  }
  if (!Number.isInteger(input.quotaTotal) || input.quotaTotal < 1 || input.quotaTotal > 1_000_000) {
    throw new CrmError("Kuota hadiah harus angka bulat 1 sampai 1.000.000.");
  }
  if (!Number.isInteger(input.winChanceBp) || input.winChanceBp < 1 || input.winChanceBp > CHANCE_SCALE) {
    throw new CrmError("Peluang menang antara 0,01% dan 100%.");
  }
}

/** Ids a campaign may name: the merchant's stores (narrowed to the staff member's), dishes and voucher programmes. */
export interface KnownWinIds {
  storeIds: ReadonlySet<string>;
  dishIds: ReadonlySet<string>;
  voucherProgramIds: ReadonlySet<string>;
}

export async function saveWinCampaign(db: CrmConn, merchantId: string, id: string | null, input: WinCampaignInput, known: KnownWinIds): Promise<string> {
  validateWinCampaign(input);
  checkKnownIds(input.storeIds, known.storeIds, "Cabang yang dipilih tidak ditemukan. Muat ulang halaman.");
  if (input.conditionType === "dish") checkKnownIds([input.conditionDishId!], known.dishIds, "Menu syarat tidak ditemukan.");
  if (input.prizeType === "voucher") checkKnownIds([input.voucherProgramId!], known.voucherProgramIds, "Voucher hadiah tidak ditemukan.");
  const values = {
    name: input.name.trim(),
    kind: input.kind,
    starts_at: input.startsAt,
    ends_at: input.endsAt,
    store_ids: input.storeIds && input.storeIds.length > 0 ? input.storeIds : null,
    condition_type: input.conditionType,
    min_spend: input.conditionType === "min_spend" ? input.minSpend : 0,
    condition_dish_id: input.conditionType === "dish" ? input.conditionDishId : null,
    prize_type: input.prizeType,
    voucher_program_id: input.prizeType === "voucher" ? input.voucherProgramId : null,
    prize_points: input.prizeType === "points" ? input.prizePoints : null,
    quota_total: input.quotaTotal,
    win_chance_bp: input.winChanceBp,
    is_active: input.isActive,
    updated_at: new Date(),
  };
  return inTransaction(db, async (trx) => {
    if (!id) {
      const row = await trx.insertInto("crm_win_campaigns").values({ ...values, merchant_id: merchantId }).returning("id").executeTakeFirstOrThrow();
      return row.id;
    }
    // Locked so a draw cannot win a prize between the check and the new quota.
    const existing = await trx
      .selectFrom("crm_win_campaigns")
      .select("prizes_won")
      .where("merchant_id", "=", merchantId)
      .where("id", "=", id)
      .forUpdate()
      .executeTakeFirst();
    if (!existing) throw new CrmError("Kartu gosok & hadiah tidak ditemukan.", "not_found");
    if (input.quotaTotal < existing.prizes_won) {
      throw new CrmError(`Sudah ${existing.prizes_won.toLocaleString("id-ID")} hadiah dimenangkan, jadi kuota tidak bisa lebih kecil dari itu.`);
    }
    await trx.updateTable("crm_win_campaigns").set(values).where("merchant_id", "=", merchantId).where("id", "=", id).execute();
    return id;
  });
}

export interface WinCampaignSummary extends WinCampaign {
  draws: number;
  /** Won and paid out to a member. */
  awarded: number;
  /** Won by a guest who has not given a phone or email yet. */
  unclaimed: number;
}

/** The merchant's campaigns with their numbers. With a scope, campaigns only for other stores are left out. */
export async function listWinCampaigns(db: CrmConn, merchantId: string, scope: StoreScope = null): Promise<WinCampaignSummary[]> {
  const rows = await db
    .selectFrom("crm_win_campaigns as c")
    .selectAll("c")
    .select([
      sql<string>`(SELECT count(*) FROM crm_win_draws d WHERE d.campaign_id = c.id)`.as("draws"),
      sql<string>`(SELECT count(*) FROM crm_win_draws d WHERE d.campaign_id = c.id AND d.prize_status = 'awarded')`.as("awarded"),
      sql<string>`(SELECT count(*) FROM crm_win_draws d WHERE d.campaign_id = c.id AND d.prize_status = 'unclaimed')`.as("unclaimed"),
    ])
    .where("c.merchant_id", "=", merchantId)
    .orderBy("c.is_active", "desc")
    .orderBy("c.ends_at", "desc")
    .execute();
  return rows
    .filter((row) => programInScope({ storeIds: row.store_ids }, scope))
    .map((row) => ({ ...toCampaign(row), draws: toInt(row.draws), awarded: toInt(row.awarded), unclaimed: toInt(row.unclaimed) }));
}

// ---------------------------------------------------------------- The guest's draw

/** Paid as the server knows it: a verified gateway payment or the cashier's, never the browser's word. */
export function orderPaid(snapshot: Pick<OrderSnapshot, "paymentStatus" | "status">): boolean {
  return snapshot.paymentStatus === "paid" && !["pending_payment", "expired", "cancelled", "refunded"].includes(snapshot.status);
}

export function meetsCondition(campaign: Pick<WinCampaign, "conditionType" | "minSpend" | "conditionDishId">, snapshot: Pick<OrderSnapshot, "subtotal" | "items">): boolean {
  if (campaign.conditionType === "min_spend") return snapshot.subtotal >= campaign.minSpend;
  return snapshot.items.some((item) => item.depth === 0 && item.dishId === campaign.conditionDishId && item.qty > 0);
}

/**
 * Why a win could not be paid out now, or null when it can. Studio shows the reason; the guest side
 * does not offer such a campaign at all (`findWinOffer`), so both read this one rule.
 */
export function prizeBlocker(
  campaign: Pick<WinCampaign, "prizeType">,
  voucher: Pick<VoucherProgram, "isActive" | "endsAt"> | null,
  /** The programme, or only whether it is active. */
  loyalty: boolean | { isActive: boolean; mode: string },
  now: Date,
): string | null {
  if (campaign.prizeType === "points") {
    // In stamp mode the ledger counts stamps, so a points prize would arrive as stamps (#405).
    if (typeof loyalty === "object" && loyalty.mode === "stamps") return "Hadiah poin tidak bisa dipakai dengan kartu stempel. Pilih voucher sebagai hadiah.";
    return (typeof loyalty === "object" ? loyalty.isActive : loyalty) ? null : "Program poin sedang tidak aktif.";
  }
  if (!voucher) return "Voucher hadiah tidak ditemukan.";
  if (!voucher.isActive) return "Voucher hadiah sedang tidak aktif.";
  if (voucher.endsAt && voucher.endsAt <= now) return "Voucher hadiah sudah berakhir.";
  return null;
}

export type WinCampaignState = "inactive" | "scheduled" | "ended" | "quota_full" | "prize_blocked" | "live";

/**
 * Whether an order placed now could play, as Studio labels it: the same checks `findWinOffer` makes
 * (switched on, inside the period, prizes left, prize payable), before the order's own condition.
 */
export function winCampaignState(
  campaign: Pick<WinCampaign, "isActive" | "startsAt" | "endsAt" | "prizesWon" | "quotaTotal">,
  blocker: string | null,
  now: Date,
): WinCampaignState {
  if (!campaign.isActive) return "inactive";
  if (campaign.startsAt > now) return "scheduled";
  if (campaign.endsAt <= now) return "ended";
  if (campaign.prizesWon >= campaign.quotaTotal) return "quota_full";
  if (blocker) return "prize_blocked";
  return "live";
}

async function prizeDeliverable(db: CrmConn, merchantId: string, campaign: WinCampaign, now: Date): Promise<boolean> {
  const voucher = campaign.prizeType === "voucher" ? await getVoucherProgram(db, merchantId, campaign.voucherProgramId!) : null;
  const loyalty = campaign.prizeType === "points" ? await ensureProgram(db, merchantId) : false;
  return prizeBlocker(campaign, voucher, loyalty, now) === null;
}

/**
 * The campaign this order may play, or null. The status page's card and the draw both use this one
 * predicate, so a card is never shown for an order the draw would refuse. With `campaignId`, only that
 * campaign is considered: the draw plays the campaign the guest was shown, or none.
 */
export async function findWinOffer(db: CrmConn, snapshot: OrderSnapshot, now: Date, campaignId?: string): Promise<WinCampaign | null> {
  if (!orderPaid(snapshot) || !SELF_ORDER_SOURCES.includes(snapshot.source)) return null;
  if (now.getTime() - snapshot.orderedAt.getTime() > DRAW_WINDOW_HOURS * 3_600_000) return null;
  const rows = await db
    .selectFrom("crm_win_campaigns")
    .selectAll()
    .where("merchant_id", "=", snapshot.merchantId)
    .where("is_active", "=", true)
    .where("starts_at", "<=", snapshot.orderedAt)
    .where("ends_at", ">", snapshot.orderedAt)
    .where(sql<boolean>`prizes_won < quota_total`)
    .where(sql<boolean>`(store_ids IS NULL OR ${snapshot.storeId}::uuid = ANY(store_ids))`)
    .$if(campaignId !== undefined, (qb) => qb.where("id", "=", campaignId!))
    .orderBy("ends_at")
    .orderBy("created_at")
    .orderBy("id")
    .execute();
  for (const row of rows) {
    const campaign = toCampaign(row);
    if (meetsCondition(campaign, snapshot) && (await prizeDeliverable(db, snapshot.merchantId, campaign, now))) return campaign;
  }
  return null;
}

export type WinPrizeView = { type: "points"; points: number } | { type: "voucher"; name: string };

/** What the guest sees before playing: never the result, which does not exist yet. */
export interface WinOfferView {
  /** The campaign shown; the guest's draw names it, so it plays this campaign or none. */
  campaignId: string;
  campaignName: string;
  kind: WinKind;
  prize: WinPrizeView;
}

export interface WinDrawView extends WinOfferView {
  outcome: "won" | "lost";
  prizeStatus: "awarded" | "unclaimed" | null;
  voucherCode: string | null;
  voucherExpiresAt: Date | null;
}

async function prizeView(db: CrmConn, merchantId: string, campaign: Pick<WinCampaign, "prizeType" | "prizePoints" | "voucherProgramId">): Promise<WinPrizeView> {
  if (campaign.prizeType === "points") return { type: "points", points: campaign.prizePoints! };
  const program = await getVoucherProgram(db, merchantId, campaign.voucherProgramId!);
  // The foreign key keeps the programme, so this is a broken invariant; the guest's card says so
  // instead of failing the request.
  if (!program) throw new CrmError("Voucher hadiah tidak ditemukan.", "not_found");
  return { type: "voucher", name: program.name };
}

export async function offerView(db: CrmConn, merchantId: string, campaign: WinCampaign): Promise<WinOfferView> {
  return { campaignId: campaign.id, campaignName: campaign.name, kind: campaign.kind, prize: await prizeView(db, merchantId, campaign) };
}

/** The order's draw as the guest sees it, or null when it has not played. */
export async function getWinDraw(db: CrmConn, merchantId: string, orderId: string): Promise<WinDrawView | null> {
  const row = await db
    .selectFrom("crm_win_draws as d")
    .innerJoin("crm_win_campaigns as c", (join) => join.onRef("c.id", "=", "d.campaign_id").onRef("c.merchant_id", "=", "d.merchant_id"))
    .leftJoin("crm_vouchers as v", "v.id", "d.voucher_id")
    .select(["d.outcome", "d.prize_status", "c.id", "c.name", "c.kind", "c.prize_type", "c.prize_points", "c.voucher_program_id", "v.code", "v.expires_at"])
    .where("d.merchant_id", "=", merchantId)
    .where("d.source_order_id", "=", orderId)
    .executeTakeFirst();
  if (!row) return null;
  return {
    campaignId: row.id,
    campaignName: row.name,
    kind: row.kind as WinKind,
    prize: await prizeView(db, merchantId, { prizeType: row.prize_type as WinPrize, prizePoints: row.prize_points, voucherProgramId: row.voucher_program_id }),
    outcome: row.outcome as "won" | "lost",
    prizeStatus: row.prize_status as WinDrawView["prizeStatus"],
    voucherCode: row.code,
    voucherExpiresAt: row.expires_at,
  };
}

const lockOrder = (trx: CrmTx, orderId: string) => sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:win:${orderId}`}, 0))`.execute(trx);

/** Pays a win to a member through the voucher or points ledger, and marks the draw awarded. */
async function awardPrize(trx: CrmTx, input: { merchantId: string; drawId: string; orderId: string; campaignId: string; customerId: string; now: Date }) {
  const campaign = toCampaign(
    await trx.selectFrom("crm_win_campaigns").selectAll().where("merchant_id", "=", input.merchantId).where("id", "=", input.campaignId).executeTakeFirstOrThrow(),
  );
  let voucherId: string | null = null;
  let pointTransactionId: string | null = null;
  if (campaign.prizeType === "voucher") {
    voucherId = (
      await issueVoucher(trx, {
        merchantId: input.merchantId,
        programId: campaign.voucherProgramId!,
        customerId: input.customerId,
        reason: "campaign",
        now: input.now,
        sourceOrderId: input.orderId,
      })
    ).id;
  } else {
    const program = await ensureProgram(trx, input.merchantId);
    if (!program.isActive) throw new CrmError("Program poin sedang tidak aktif, jadi poin hadiah belum bisa diberikan.", "program_inactive");
    if (program.mode === "stamps") throw new CrmError("Hadiah poin tidak bisa dipakai dengan kartu stempel.", "stamp_mode");
    pointTransactionId = (
      await creditPoints(trx, {
        merchantId: input.merchantId,
        customerId: input.customerId,
        kind: "bonus",
        points: campaign.prizePoints!,
        idempotencyKey: `win:${input.orderId}`,
        reference: input.orderId,
        note: `Hadiah ${campaign.name}`,
        now: input.now,
        expiresAt: addMonths(input.now, program.pointsExpiryMonths),
      })
    ).transactionId;
  }
  await trx
    .updateTable("crm_win_draws")
    .set({ prize_status: "awarded", customer_id: input.customerId, voucher_id: voucherId, point_transaction_id: pointTransactionId, awarded_at: input.now })
    .where("id", "=", input.drawId)
    .execute();
}

/**
 * Plays the order's campaign once. A repeated call, or one racing it, gets the first draw back. The
 * quota is taken with one conditional update, so parallel winners can never pass it; a draw that
 * rolled a win after the last prize went counts as lost. With `campaignId` (the guest's draw), only
 * the campaign the guest was offered plays. Returns null when the order may not play.
 */
export async function drawForOrder(
  db: CrmConn,
  snapshot: OrderSnapshot,
  options: { now?: Date; roll?: Roll; campaignId?: string } = {},
): Promise<WinDrawView | null> {
  const now = options.now ?? new Date();
  const { merchantId, orderId } = snapshot;
  return inTransaction(db, async (trx) => {
    await lockOrder(trx, orderId);
    const existing = await getWinDraw(trx, merchantId, orderId);
    if (existing) return existing;
    const campaign = await findWinOffer(trx, snapshot, now, options.campaignId);
    if (!campaign) return null;
    let won = rollWins(campaign.winChanceBp, options.roll);
    if (won) {
      const taken = await trx
        .updateTable("crm_win_campaigns")
        .set((eb) => ({ prizes_won: eb("prizes_won", "+", 1) }))
        .where("merchant_id", "=", merchantId)
        .where("id", "=", campaign.id)
        .where(sql<boolean>`prizes_won < quota_total`)
        .returning("id")
        .executeTakeFirst();
      won = Boolean(taken);
    }
    const customerId = won && snapshot.contact ? ((await identifyCustomer(trx, merchantId, snapshot.contact, now))?.customerId ?? null) : null;
    const draw = await trx
      .insertInto("crm_win_draws")
      .values({
        merchant_id: merchantId,
        campaign_id: campaign.id,
        source_order_id: orderId,
        store_id: snapshot.storeId,
        outcome: won ? "won" : "lost",
        prize_status: won ? "unclaimed" : null,
        drawn_at: now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    if (customerId) await awardPrize(trx, { merchantId, drawId: draw.id, orderId, campaignId: campaign.id, customerId, now });
    return getWinDraw(trx, merchantId, orderId);
  });
}

/**
 * A guest who won without giving a phone or email gives one now; that makes them a member the same
 * way checkout does (`identifyCustomer`), and the prize is paid to them. Claiming twice returns the
 * first result.
 */
export async function claimWinPrize(db: CrmConn, snapshot: OrderSnapshot, contact: ContactInput, now: Date = new Date()): Promise<WinDrawView> {
  const { merchantId, orderId } = snapshot;
  return inTransaction(db, async (trx) => {
    await lockOrder(trx, orderId);
    const draw = await trx
      .selectFrom("crm_win_draws")
      .select(["id", "campaign_id", "outcome", "prize_status"])
      .where("merchant_id", "=", merchantId)
      .where("source_order_id", "=", orderId)
      .executeTakeFirst();
    if (!draw || draw.outcome !== "won") throw new CrmError("Tidak ada hadiah untuk pesanan ini.", "not_found");
    if (draw.prize_status === "unclaimed") {
      if (!orderPaid(snapshot)) throw new CrmError("Pesanan ini dibatalkan, jadi hadiahnya tidak bisa diklaim.", "order_not_paid");
      const identified = await identifyCustomer(trx, merchantId, contact, now);
      if (!identified) {
        const phone = normalizePhone(contact.phone);
        if (phone && (await isPhoneErased(trx, merchantId, phone))) throw new CrmError(ERASED_NUMBER_MESSAGE, "invalid_contact");
        throw new CrmError("Nomor HP belum benar.", "invalid_contact");
      }
      await awardPrize(trx, { merchantId, drawId: draw.id, orderId, campaignId: draw.campaign_id, customerId: identified.customerId, now });
    }
    return (await getWinDraw(trx, merchantId, orderId))!;
  });
}
