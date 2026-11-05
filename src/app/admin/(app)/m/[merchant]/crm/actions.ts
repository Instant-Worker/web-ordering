"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/admin/action-state";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant, type MerchantContext } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { loadEmailSender, loadMenuIndex, loadOwnWhatsAppNumber, loadRewardBlocks, loadStoreNames } from "@/server/crm-bridge";
import { ORDER_SOURCES, type OrderSource } from "@/server/crm/contracts";
import { eraseCustomer, recordConsent, updateProfile } from "@/server/crm/customers";
import { addTestCustomer } from "@/server/crm/test-customers";
import { isOwner } from "@/server/anomaly/shifts";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { CrmError } from "@/server/crm/errors";
import { FeedbackError, parseReviewUrl, saveFeedbackSettings } from "@/server/feedback/feedback";
import {
  cancelCampaign,
  getCampaign,
  getTemplate,
  saveAutomation,
  saveCampaign,
  saveTemplate,
  senderModes,
  setAutomationActive,
  type AutomationTrigger,
  type MessageChannel,
  type MessagePurpose,
  TEMPLATE_VARIABLES,
} from "@/server/crm/messaging";
import { promoChannelOff } from "@/server/crm/quick-promo";
import { scheduleCampaign } from "@/server/crm/send-reach";
import { adjustPoints } from "@/server/crm/points";
import { REVIEW_LINK_EMPTY_WHILE_ON_ERROR, REVIEW_LINK_ERROR, REVIEW_NEEDS_LINK_ERROR, getReviewSettings, saveReviewSettings } from "@/server/crm/review-invite";
import { sendReviewInviteTest } from "@/server/crm/review-invite-test";
import { resetStyleText, saveStyleText, type StyleText } from "@/server/crm/styles";
import { sendStyleTest } from "@/server/crm/style-test";
import { configuredSender, whatsAppProvider } from "@/server/crm/providers";
import { listTiers, saveProgram, saveTiers } from "@/server/crm/program";
import { assertCustomerInScope, programInScope, requireAllStores, storesInScope, type StoreScope } from "@/server/crm/scope";
import { deleteOfferRule, saveOfferRule, setOfferRuleActive, type OfferType, type Placement } from "@/server/crm/recommendations";
import { deleteSegment, parseSegmentRules, saveSegment } from "@/server/crm/segments";
import { getVoucherProgram, issueVoucher, listVoucherPrograms, saveVoucherProgram, voidVoucher, type DiscountType } from "@/server/crm/vouchers";
import { chancePercentToBp, saveWinCampaign, type WinCondition, type WinKind, type WinPrize } from "@/server/crm/win-campaigns";
import { trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import { captureServerError } from "@/server/telemetry/posthog";
import { refreshSuggestions } from "@/server/crm/suggestions";
import type { CrmAction } from "@/lib/telemetry/events";
import { CrmAssistantError, getCrmAssistant, parseMessageDraft } from "@/server/ai/crm-assistant";
import { DRAFT_BRIEF_MAX } from "@/server/ai/crm-prompt";
import { AI_LIMIT_MESSAGE } from "@/server/ai/menu-assistant";
import { consumeRate, consumeRateOnce } from "@/server/limits";
import { aiAssistEnabled, trackAiUse } from "@/server/telemetry/staff";
import { crmStoreScope } from "./_lib/access";
import { promoSenderOffText, senderOffMessage } from "./_lib/campaign-status";

class InputError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (formData: FormData, name: string) => String(formData.get(name) ?? "").trim();
const checked = (formData: FormData, name: string) => formData.get(name) === "on";

function uuid(formData: FormData, name: string): string {
  const value = text(formData, name);
  if (!UUID.test(value)) throw new InputError("Data tidak ditemukan. Muat ulang halaman.");
  return value;
}

function optionalUuid(formData: FormData, name: string): string | null {
  const value = text(formData, name);
  if (!value) return null;
  if (!UUID.test(value)) throw new InputError("Data tidak ditemukan. Muat ulang halaman.");
  return value;
}

/** A whole number typed by staff; "Rp 25.000" and "25.000" both read as 25000. */
function whole(formData: FormData, name: string, label: string, fallback?: number): number {
  const raw = text(formData, name).replace(/^rp\s*/i, "").replace(/[.\s]/g, "");
  if (!raw) {
    if (fallback !== undefined) return fallback;
    throw new InputError(`${label} wajib diisi.`);
  }
  if (!/^-?\d+$/.test(raw)) throw new InputError(`${label} harus angka bulat.`);
  return Number(raw);
}

function optionalWhole(formData: FormData, name: string, label: string): number | null {
  return text(formData, name) ? whole(formData, name, label) : null;
}

/** A datetime-local value, read as Indonesian western time. */
function localDateTime(formData: FormData, name: string): Date | null {
  const value = text(formData, name);
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new InputError("Tanggal dan jam tidak valid.");
  const date = new Date(`${value}:00+07:00`);
  if (Number.isNaN(date.getTime())) throw new InputError("Tanggal dan jam tidak valid.");
  return date;
}

function localDate(formData: FormData, name: string, endOfDay = false): Date | null {
  const value = text(formData, name);
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new InputError("Tanggal tidak valid.");
  return new Date(`${value}T${endOfDay ? "23:59:59" : "00:00:00"}+07:00`);
}

/** `storeScope` is null for staff who manage every store; otherwise the stores they manage. */
type Context = MerchantContext & { crm: CrmDb; merchantId: string; storeScope: StoreScope };

/**
 * Runs one CRM change for the merchant in the URL: checks the permission, turns input and CRM
 * errors into a message on the form, and refreshes the CRM pages. Staff limited to some stores act
 * only on customers of those stores, and cannot change settings that apply to every store.
 */
async function run(action: CrmAction, slug: string, permission: string, change: (context: Context) => Promise<string | void>): Promise<ActionState> {
  const context = await requireMerchant(slug);
  if (!hasPermission(context.access, permission)) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  let destination: string | void;
  try {
    const merchantId = context.access.merchantId;
    const storeScope = await crmStoreScope(merchantId, context.access.membershipId);
    destination = await change({ ...context, crm: crmDb(getDb()), merchantId, storeScope });
  } catch (error) {
    if (error instanceof InputError || error instanceof CrmError || error instanceof FeedbackError) {
      trackStaffActionRejected(action, context, error instanceof CrmError ? "rule" : "input");
      return { error: error.message };
    }
    throw error;
  }
  trackStaffAction("crm", action, context);
  revalidatePath(`/admin/m/${slug}/crm`, "layout");
  // Offer rules live under Menu since #400.
  if (action.startsWith("offer_rule_")) revalidatePath(`/admin/m/${slug}/saran-tambahan`);
  if (destination) redirect(destination);
  return { saved: Date.now() };
}

// ---------------------------------------------------------------- Programme and tiers

export async function saveProgramAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("program_saved", slug, "crm.write", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "program poin");
    await saveProgram(crm, merchantId, {
      isActive: checked(formData, "isActive"),
      spendPerPoint: whole(formData, "spendPerPoint", "Belanja per poin"),
      pointValue: whole(formData, "pointValue", "Nilai 1 poin"),
      pointsExpiryMonths: whole(formData, "pointsExpiryMonths", "Masa berlaku poin"),
      minRedeemPoints: whole(formData, "minRedeemPoints", "Minimal poin ditukar"),
      maxRedeemPercent: whole(formData, "maxRedeemPercent", "Maksimal bayar dengan poin"),
      redeemRequiresVerified: checked(formData, "redeemRequiresVerified"),
      tierWindowMonths: whole(formData, "tierWindowMonths", "Periode hitung level"),
      promoCapDays: formData.has("promoCapDays") ? whole(formData, "promoCapDays", "Batas promo") : undefined,
      // A locked switch sends no mode (its radios are disabled), so the saved mode stays (#405).
      mode: formData.get("mode") === "stamps" ? "stamps" : formData.get("mode") === "points" ? "points" : undefined,
      stampMinSpend: formData.has("stampMinSpend") ? whole(formData, "stampMinSpend", "Minimal belanja per stempel") : undefined,
      stampsPerCard: formData.has("stampsPerCard") ? whole(formData, "stampsPerCard", "Stempel per kartu") : undefined,
      stampRewardDishId: optionalUuid(formData, "stampRewardDishId"),
    }, {
      dishes: new Map((await loadMenuIndex(getDb(), merchantId)).dishes.map((d) => [d.id, d.name])),
      unavailableDishes: await loadRewardBlocks(getDb(), merchantId),
    });
  });
}

export async function saveTiersAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("tiers_saved", slug, "crm.write", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "level");
    const existing = new Set((await listTiers(crm, merchantId)).map((t) => t.id));
    const ids = formData.getAll("tierId").map(String);
    const tiers = ids
      .map((rawId, index) => ({
        id: rawId && existing.has(rawId) ? rawId : null,
        name: String(formData.getAll("name")[index] ?? "").trim(),
        minSpend: Number(String(formData.getAll("minSpend")[index] ?? "").replace(/[.\s]/g, "")),
        earnMultiplier: Number(String(formData.getAll("earnMultiplier")[index] ?? "").replace(",", ".")),
        benefits: String(formData.getAll("benefits")[index] ?? "").trim() || null,
        color: String(formData.getAll("color")[index] ?? "#8a8f98"),
        remove: formData.getAll("remove").map(String).includes(String(index)),
      }))
      .filter((t) => !t.remove && (t.id || t.name));
    await saveTiers(
      crm,
      merchantId,
      tiers.map((tier) => ({ id: tier.id, name: tier.name, minSpend: tier.minSpend, earnMultiplier: tier.earnMultiplier, benefits: tier.benefits, color: tier.color })),
    );
  });
}

// ---------------------------------------------------------------- Guest feedback

/** The guest feedback switch and public review link apply to every store (ADR-041). */
export async function saveFeedbackSettingsAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("feedback_settings_saved", slug, "crm.write", async ({ merchantId, storeScope }) => {
    requireAllStores(storeScope, "pengaturan penilaian tamu");
    await saveFeedbackSettings(getDb(), merchantId, { enabled: checked(formData, "isEnabled"), reviewUrl: parseReviewUrl(text(formData, "reviewUrl")) });
  });
}

const REVIEW_LINK_ERRORS = [REVIEW_LINK_ERROR, REVIEW_NEEDS_LINK_ERROR, REVIEW_LINK_EMPTY_WHILE_ON_ERROR];

/**
 * The "Ulasan Google" card (#406, ADR-094): the switch, who is invited, and one review link per branch.
 * Owner-level like the other settings that apply to every store; the server checks each link again.
 */
export async function saveReviewInviteSettingsAction(slug: string, _prev: ActionState, formData: FormData) {
  const result = await run("review_invite_settings_saved", slug, "crm.write", async ({ crm, merchantId, access, storeScope }) => {
    if (!access.membershipId || !(await isOwner(getDb(), merchantId, access.membershipId))) throw new InputError("Hanya owner yang bisa mengatur ajakan ulasan Google.");
    requireAllStores(storeScope, "ajakan ulasan Google");
    const stores = await loadStoreNames(getDb(), merchantId);
    const links = Object.fromEntries([...stores.keys()].map((id) => [id, text(formData, `link:${id}`)]));
    await saveReviewSettings(crm, merchantId, { enabled: checked(formData, "reviewInviteOn"), audience: text(formData, "reviewAudience"), links, storeNames: stores }, new Set(stores.keys()));
  });
  // The card saves on its own: a refused link shows under the link field, any other refusal (permission, branch scope) stays the form's own line (#878).
  return result.error && REVIEW_LINK_ERRORS.some((sentence) => result.error!.includes(sentence)) ? { ...result, field: "reviewLink" } : result;
}

export interface ReviewInviteTestState {
  error?: string;
  /** Where the test went, in a sentence. */
  sent?: string;
}

/**
 * "Kirim tes ke nomor uji" on the Ulasan Google card (#878): the invite for one branch, with its saved
 * link, to the Owner's own WhatsApp number that agreed to the daily summary. Shares the ten-an-hour limit of "Kirim tes".
 */
export async function sendReviewInviteTestAction(slug: string, input: { storeId: string; nonce: string }): Promise<ReviewInviteTestState> {
  const context = await requireMerchant(slug);
  if (!hasPermission(context.access, "crm.write")) {
    trackStaffActionDenied("review_invite_tested", context);
    return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  const merchantId = context.access.merchantId;
  try {
    const db = getDb();
    if (!context.access.membershipId || !(await isOwner(db, merchantId, context.access.membershipId))) throw new InputError("Hanya owner yang bisa mengirim tes ajakan ulasan.");
    requireAllStores(await crmStoreScope(merchantId, context.access.membershipId), "ajakan ulasan Google");
    const storeName = (await loadStoreNames(db, merchantId)).get(String(input?.storeId));
    if (!storeName) throw new InputError("Cabang tidak ditemukan. Muat ulang halaman.");
    const nonce = typeof input?.nonce === "string" ? input.nonce : "";
    const crm = crmDb(db);
    const to = await loadOwnWhatsAppNumber(db, merchantId, context.access.membershipId);
    if (!to) throw new InputError("Kirim tes memakai nomor Anda yang sudah setuju di Ringkasan harian. Tambahkan nomor Anda di sana dulu.");
    const settings = await getReviewSettings(crm, merchantId);
    await sendReviewInviteTest(crm, configuredSender(), {
      merchantId,
      storeName,
      link: settings.links[input.storeId] ?? null,
      to,
      firstName: context.user.fullName,
      nonce,
      now: new Date(),
      env: process.env,
      spend: () => consumeRateOnce(db, "style_test_user", `${merchantId}:${context.user.userId}`, nonce),
    });
    trackStaffAction("crm", "review_invite_tested", context);
    // The development sender only records: say so instead of claiming a delivery.
    if (senderModes().whatsapp === "fake") return { sent: "Tes dicatat oleh pengirim uji server ini, tidak sampai ke HP." };
    return { sent: `Tes terkirim ke WhatsApp ${to}.` };
  } catch (error) {
    if (error instanceof InputError || error instanceof CrmError) {
      trackStaffActionRejected("review_invite_tested", context, error instanceof CrmError ? "rule" : "input");
      return { error: error.message };
    }
    throw error;
  }
}

// ---------------------------------------------------------------- Vouchers

export async function saveVoucherProgramAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("voucher_program_saved", slug, "crm.write", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "voucher");
    const id = optionalUuid(formData, "id");
    const discountType = text(formData, "discountType") as DiscountType;
    const shared = text(formData, "sharedCode").toUpperCase().replace(/\s+/g, "");
    const storeIds = formData.getAll("storeIds").map(String).filter(Boolean);
    const channels = formData.getAll("channels").map(String).filter(Boolean);
    const [menu, stores] = await Promise.all([loadMenuIndex(getDb(), merchantId), loadStoreNames(getDb(), merchantId)]);
    const freeDishId = discountType === "free_dish" ? optionalUuid(formData, "freeDishId") : null;
    const known = { storeIds: storesInScope(stores.keys(), storeScope), dishIds: new Set(menu.dishes.map((d) => d.id)) };
    await saveVoucherProgram(crm, merchantId, id, {
      name: text(formData, "name"),
      discountType,
      value: discountType === "free_dish" ? 0 : whole(formData, "value", "Nilai diskon"),
      maxDiscount: discountType === "percent" ? optionalWhole(formData, "maxDiscount", "Maksimal diskon") : null,
      minSpend: whole(formData, "minSpend", "Minimal belanja", 0),
      freeDishId,
      storeIds: storeIds.length ? storeIds : null,
      channels: channels.length ? channels : null,
      sharedCode: shared || null,
      validDays: whole(formData, "validDays", "Masa berlaku", 30),
      startsAt: localDate(formData, "startsAt"),
      endsAt: localDate(formData, "endsAt", true),
      usageLimit: optionalWhole(formData, "usageLimit", "Kuota"),
      perCustomerLimit: whole(formData, "perCustomerLimit", "Batas per pelanggan", 1),
      pointsCost: optionalWhole(formData, "pointsCost", "Harga poin"),
      minTierRank: whole(formData, "minTierRank", "Level minimal", 0),
      isActive: checked(formData, "isActive"),
    }, known);
  });
}

// ---------------------------------------------------------------- Self-order prize campaigns (ADR-048)

export async function saveWinCampaignAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("win_campaign_saved", slug, "crm.write", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "kartu gosok & hadiah");
    const id = optionalUuid(formData, "id");
    const conditionType = text(formData, "conditionType") as WinCondition;
    const prizeType = text(formData, "prizeType") as WinPrize;
    const startsAt = localDate(formData, "startsAt");
    const endsAt = localDate(formData, "endsAt", true);
    if (!startsAt || !endsAt) throw new InputError("Isi tanggal mulai dan selesai.");
    const winChanceBp = chancePercentToBp(text(formData, "winChance"));
    if (winChanceBp === null) throw new InputError("Peluang menang antara 0,01% dan 100%, misalnya 25 atau 12,5.");
    const storeIds = formData.getAll("storeIds").map(String).filter(Boolean);
    const [menu, stores, vouchers] = await Promise.all([
      loadMenuIndex(getDb(), merchantId),
      loadStoreNames(getDb(), merchantId),
      listVoucherPrograms(crm, merchantId),
    ]);
    await saveWinCampaign(
      crm,
      merchantId,
      id,
      {
        name: text(formData, "name"),
        kind: text(formData, "kind") as WinKind,
        startsAt,
        endsAt,
        storeIds: storeIds.length ? storeIds : null,
        conditionType,
        minSpend: conditionType === "min_spend" ? whole(formData, "minSpend", "Minimal belanja") : 0,
        conditionDishId: conditionType === "dish" ? optionalUuid(formData, "conditionDishId") : null,
        prizeType,
        voucherProgramId: prizeType === "voucher" ? optionalUuid(formData, "voucherProgramId") : null,
        prizePoints: prizeType === "points" ? whole(formData, "prizePoints", "Poin hadiah") : null,
        quotaTotal: whole(formData, "quotaTotal", "Kuota hadiah"),
        winChanceBp,
        isActive: checked(formData, "isActive"),
      },
      {
        storeIds: storesInScope(stores.keys(), storeScope),
        dishIds: new Set(menu.dishes.map((d) => d.id)),
        voucherProgramIds: new Set(vouchers.map((v) => v.id)),
      },
    );
  });
}

export async function issueVoucherAction(slug: string, customerId: string, _prev: ActionState, formData: FormData) {
  return run("voucher_issued", slug, "crm.write", async ({ crm, merchantId, access, storeScope }) => {
    const programId = uuid(formData, "programId");
    await assertCustomerInScope(crm, merchantId, customerId, storeScope);
    const program = await getVoucherProgram(crm, merchantId, programId);
    if (!program || !programInScope(program, storeScope)) throw new InputError("Voucher tidak ditemukan.");
    await inTransaction(crm, (trx) =>
      issueVoucher(trx, { merchantId, programId, customerId, reason: "manual", now: new Date(), issuedBy: access.membershipId }),
    );
  });
}

export async function voidVoucherAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("voucher_voided", slug, "crm.write", async ({ crm, merchantId, storeScope }) => {
    await voidVoucher(crm, merchantId, uuid(formData, "voucherId"), storeScope);
  });
}

// ---------------------------------------------------------------- Customers

export async function adjustPointsAction(slug: string, customerId: string, _prev: ActionState, formData: FormData) {
  return run("points_adjusted", slug, "crm.points_adjust", async ({ crm, merchantId, access, storeScope }) => {
    if (!access.membershipId) throw new InputError("Penyesuaian poin dicatat atas nama staf merchant. Masuk dengan akun staf.");
    await assertCustomerInScope(crm, merchantId, customerId, storeScope);
    const points = whole(formData, "points", "Jumlah poin");
    await adjustPoints(crm, {
      merchantId,
      customerId,
      points: text(formData, "direction") === "minus" ? -Math.abs(points) : Math.abs(points),
      note: text(formData, "note"),
      membershipId: access.membershipId,
    });
  });
}

/**
 * A birthday or a promo consent can make a ready suggestion (#544 question): recount today's now
 * instead of waiting for the nightly run, up to 20 hours away. The save already happened, so a
 * failure here is reported, not shown.
 */
async function refreshReadySuggestions(crm: CrmDb, merchantId: string) {
  try {
    await refreshSuggestions(crm, merchantId, new Date());
  } catch (error) {
    captureServerError(error, { service: "crm", tags: { job: "refresh_suggestions" } });
  }
}

export async function updateProfileAction(slug: string, customerId: string, _prev: ActionState, formData: FormData) {
  return run("customer_profile_updated", slug, "crm.write", async ({ crm, merchantId, storeScope }) => {
    await assertCustomerInScope(crm, merchantId, customerId, storeScope);
    const saved = await updateProfile(crm, merchantId, customerId, { name: text(formData, "name") || null, birthDate: text(formData, "birthDate") || null });
    // Only a new birthday can change a suggestion; a name edit does not wait for the recount.
    if (saved.birthDateChanged) await refreshReadySuggestions(crm, merchantId);
  });
}

export async function setConsentAction(slug: string, customerId: string, _prev: ActionState, formData: FormData) {
  return run("customer_consent_changed", slug, "crm.write", async ({ crm, merchantId, access, storeScope }) => {
    await assertCustomerInScope(crm, merchantId, customerId, storeScope);
    const channel = text(formData, "channel");
    if (channel !== "whatsapp" && channel !== "email") throw new InputError("Pilih WhatsApp atau email.");
    const granted = text(formData, "granted") === "true";
    // Email promos need the guest's own confirmation from the link in Poin saya (#630, ADR-080); staff can only record a stop.
    if (channel === "email" && granted) throw new InputError("Mau terima promo lewat email hanya bisa dicatat oleh pelanggan sendiri: isi email di Poin saya lalu buka tautan konfirmasi.");
    const changed = await recordConsent(crm, merchantId, customerId, channel, granted, "studio", access.membershipId);
    if (changed) await refreshReadySuggestions(crm, merchantId);
  });
}

export async function eraseCustomerAction(slug: string, customerId: string, _prev: ActionState, formData: FormData) {
  return run("customer_erased", slug, "crm.write", async ({ crm, merchantId, access, storeScope }) => {
    await assertCustomerInScope(crm, merchantId, customerId, storeScope);
    if (text(formData, "confirm").toUpperCase() !== "HAPUS") throw new InputError('Ketik HAPUS untuk mengonfirmasi.');
    await eraseCustomer(crm, merchantId, customerId, access.membershipId);
    return `/admin/m/${slug}/crm/customers`;
  });
}

/** "Tambah pelanggan uji" (ADR-079): the merchant's Owner only, for QA on production. */
export async function addTestCustomerAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("test_customer_added", slug, "crm.write", async ({ crm, merchantId, access, storeScope }) => {
    if (!access.membershipId || !(await isOwner(getDb(), merchantId, access.membershipId))) {
      throw new InputError("Hanya owner yang bisa menambah pelanggan uji.");
    }
    // A test customer is the whole merchant's (ADR-079): an Owner limited to some stores may not add one.
    if (storeScope) throw new InputError("Pelanggan uji berlaku untuk semua cabang, jadi hanya owner yang mengelola semua cabang yang bisa menambahnya.");
    await addTestCustomer(
      crm,
      merchantId,
      {
        name: text(formData, "name"),
        phone: text(formData, "phone"),
        email: text(formData, "email"),
        whatsappConsent: checked(formData, "whatsappConsent"),
        emailConsent: checked(formData, "emailConsent"),
      },
      access.membershipId,
    );
  });
}

// ---------------------------------------------------------------- Segments

export async function saveSegmentAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("segment_saved", slug, "crm.write", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "kelompok pelanggan");
    const id = optionalUuid(formData, "id");
    const rules = parseSegmentRules({
      orderedWithinDays: text(formData, "orderedWithinDays"),
      inactiveForDays: text(formData, "inactiveForDays"),
      minOrders: text(formData, "minOrders"),
      maxOrders: text(formData, "maxOrders"),
      minSpent: text(formData, "minSpent").replace(/[.\s]/g, ""),
      minPoints: text(formData, "minPoints").replace(/[.\s]/g, ""),
      joinedWithinDays: text(formData, "joinedWithinDays"),
      birthdayMonth: text(formData, "birthdayMonth"),
      tierIds: formData.getAll("tierIds").map(String),
      storeIds: formData.getAll("storeIds").map(String),
      sources: formData.getAll("sources").map(String),
      boughtDishIds: formData.getAll("boughtDishIds").map(String).filter(Boolean),
      consentChannel: text(formData, "consentChannel") || undefined,
    });
    const [tiers, menu, stores] = await Promise.all([listTiers(crm, merchantId), loadMenuIndex(getDb(), merchantId), loadStoreNames(getDb(), merchantId)]);
    const known = {
      tierIds: new Set(tiers.map((t) => t.id)),
      dishIds: new Set(menu.dishes.map((d) => d.id)),
      storeIds: storesInScope(stores.keys(), storeScope),
    };
    const segmentId = await saveSegment(crm, merchantId, id, { name: text(formData, "name"), description: text(formData, "description") || null, rules }, new Date(), known);
    if (!id) return `/admin/m/${slug}/crm/segments?open=${segmentId}`;
  });
}

export async function deleteSegmentAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("segment_deleted", slug, "crm.write", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "kelompok pelanggan");
    await deleteSegment(crm, merchantId, uuid(formData, "id"));
  });
}

// ---------------------------------------------------------------- Messages

export async function saveTemplateAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("template_saved", slug, "crm.campaign", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "isi pesan");
    await saveTemplate(crm, merchantId, optionalUuid(formData, "id"), {
      name: text(formData, "name"),
      channel: text(formData, "channel") as MessageChannel,
      purpose: text(formData, "purpose") as MessagePurpose,
      subject: text(formData, "subject") || null,
      body: String(formData.get("body") ?? ""),
    });
  });
}

// ---------------------------------------------------------------- Editable message texts (#539)

export interface StyleTextState {
  error?: string;
  text?: StyleText;
  /** After a reset: the text it replaced, which "Urungkan" saves back. */
  previous?: { subject: string | null; body: string };
}

interface StyleTextRequest {
  key: string;
  channel: "whatsapp" | "email";
  subject?: string | null;
  body?: string;
}

function styleTextRequest(input: unknown, withText: boolean): StyleTextRequest {
  const value = (input ?? {}) as Record<string, unknown>;
  const key = typeof value.key === "string" ? value.key : "";
  const channel = value.channel;
  if (!/^[a-z_]{1,20}\.[a-z_]{1,30}\.[a-z_]{1,20}$/.test(key) || (channel !== "whatsapp" && channel !== "email")) {
    throw new InputError("Data tidak ditemukan. Muat ulang halaman.");
  }
  if (!withText) return { key, channel };
  const body = typeof value.body === "string" ? value.body.slice(0, 4096) : "";
  const subject = typeof value.subject === "string" ? value.subject.slice(0, 1024) : null;
  return { key, channel, subject, body };
}

/**
 * Autosave and reset of a style's text. Called from the editor, not a form, so it answers with the
 * saved text; the page is not revalidated on each save, the editor already shows what was saved.
 */
async function act(action: "style_text_saved" | "style_text_reset", slug: string, change: (crm: CrmDb, merchantId: string) => Promise<StyleTextState>): Promise<StyleTextState> {
  const context = await requireMerchant(slug);
  if (!hasPermission(context.access, "crm.campaign")) {
    trackStaffActionDenied(action, context);
    return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  const merchantId = context.access.merchantId;
  try {
    requireAllStores(await crmStoreScope(merchantId, context.access.membershipId), "isi pesan");
    const result = await change(crmDb(getDb()), merchantId);
    trackStaffAction("crm", action, context);
    return result;
  } catch (error) {
    if (error instanceof InputError || error instanceof CrmError) {
      trackStaffActionRejected(action, context, error instanceof CrmError ? "rule" : "input");
      return { error: error.message };
    }
    throw error;
  }
}

export async function saveStyleTextAction(slug: string, input: unknown): Promise<StyleTextState> {
  return act("style_text_saved", slug, async (crm, merchantId) => {
    const request = styleTextRequest(input, true);
    const text = await saveStyleText(crm, merchantId, { key: request.key, channel: request.channel, subject: request.subject ?? null, body: request.body ?? "" }, { provider: whatsAppProvider() });
    return { text };
  });
}

export async function resetStyleTextAction(slug: string, input: unknown): Promise<StyleTextState> {
  return act("style_text_reset", slug, async (crm, merchantId) => {
    const request = styleTextRequest(input, false);
    const { previous, text } = await resetStyleText(crm, merchantId, request, { provider: whatsAppProvider() });
    return { text, previous };
  });
}

export interface StyleTestState {
  error?: string;
  /** Where the test went, in a sentence. */
  sent?: string;
}

/**
 * "Kirim tes" (#539): the saved text of one style, with sample data, to the staff member's own email
 * address or their own WhatsApp number that agreed to the daily summary. Ten sends an hour per person.
 */
export async function sendStyleTestAction(slug: string, input: unknown): Promise<StyleTestState> {
  const context = await requireMerchant(slug);
  if (!hasPermission(context.access, "crm.campaign")) {
    trackStaffActionDenied("style_text_tested", context);
    return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  const merchantId = context.access.merchantId;
  try {
    requireAllStores(await crmStoreScope(merchantId, context.access.membershipId), "isi pesan");
    const request = styleTextRequest(input, false);
    const nonce = typeof (input as Record<string, unknown> | null)?.nonce === "string" ? String((input as Record<string, unknown>).nonce) : "";
    const db = getDb();
    const to = request.channel === "email" ? context.user.email : await loadOwnWhatsAppNumber(db, merchantId, context.access.membershipId);
    if (!to) throw new InputError("Kirim tes WhatsApp memakai nomor Anda yang sudah setuju di Ringkasan harian. Tambahkan nomor Anda di sana dulu.");
    await sendStyleTest(crmDb(db), configuredSender(), {
      merchantId,
      merchantSlug: slug,
      key: request.key,
      channel: request.channel,
      to,
      firstName: context.user.fullName,
      nonce,
      now: new Date(),
      env: process.env,
      emailSender: await loadEmailSender(db, merchantId),
      // Spent only when the send is attempted: "belum tersambung" or an unknown text costs nothing, and
      // a retry with the same nonce counts once (QA on #600).
      spend: () => consumeRateOnce(db, "style_test_user", `${merchantId}:${context.user.userId}`, nonce),
    });
    trackStaffAction("crm", "style_text_tested", context);
    // The development sender only records: say so instead of claiming a delivery.
    if (senderModes()[request.channel] === "fake") return { sent: "Tes dicatat oleh pengirim uji server ini, tidak sampai ke HP atau email." };
    return { sent: request.channel === "email" ? `Tes terkirim ke ${to}.` : `Tes terkirim ke WhatsApp ${to}.` };
  } catch (error) {
    if (error instanceof InputError || error instanceof CrmError) {
      trackStaffActionRejected("style_text_tested", context, error instanceof CrmError ? "rule" : "input");
      return { error: error.message };
    }
    throw error;
  }
}

export interface DraftTemplateState {
  error?: string;
  subject?: string | null;
  body?: string;
  /** Changes on every draft so the editor takes it again for a repeated request. */
  at?: number;
}

/**
 * A first draft of a template from the staff member's brief (ADR-035). Nothing is saved: the draft
 * fills the editor, and staff edit it and press save. Counts against the merchant's daily AI calls.
 */
export async function draftTemplateAction(slug: string, _prev: DraftTemplateState, formData: FormData): Promise<DraftTemplateState> {
  const context = await requireMerchant(slug);
  if (!hasPermission(context.access, "crm.campaign")) return { error: "Akun Anda tidak punya izin untuk perubahan ini." };
  const merchantId = context.access.merchantId;
  if (await crmStoreScope(merchantId, context.access.membershipId)) return { error: "Akun Anda hanya mengelola cabang tertentu, jadi tidak bisa mengubah isi pesan untuk semua cabang." };
  const brief = text(formData, "brief");
  if (!brief) return { error: "Tulis dulu pesan yang ingin disampaikan." };
  if (brief.length > DRAFT_BRIEF_MAX) return { error: `Arahan maksimal ${DRAFT_BRIEF_MAX} karakter.` };
  const channel: MessageChannel = text(formData, "channel") === "email" ? "email" : "whatsapp";
  const purpose: MessagePurpose = text(formData, "purpose") === "transactional" ? "transactional" : "marketing";
  const assistant = getCrmAssistant();
  if (!assistant || !(await aiAssistEnabled(context))) return { error: "AI belum aktif di server ini." };
  const db = getDb();
  if (!(await consumeRate(db, "ai_merchant", merchantId))) return { error: AI_LIMIT_MESSAGE };
  const merchant = await db.selectFrom("merchants").select("name").where("id", "=", merchantId).executeTakeFirstOrThrow();
  const input = { merchantName: merchant.name, channel, purpose, brief, variables: TEMPLATE_VARIABLES };
  let raw: unknown;
  try {
    raw = await assistant.draftMessage(input);
  } catch (error) {
    if (!(error instanceof CrmAssistantError)) throw error;
    trackAiUse(context, "draft_message", { ok: false, reason: "provider" });
    return { error: error.message };
  }
  const parsed = parseMessageDraft(raw, input);
  trackAiUse(context, "draft_message", parsed.ok ? { ok: true } : { ok: false, reason: "unreadable" });
  return parsed.ok ? { subject: parsed.value.subject, body: parsed.value.body, at: Date.now() } : { error: parsed.error };
}

export async function saveCampaignAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("campaign_saved", slug, "crm.campaign", async ({ crm, merchantId, access, storeScope }) => {
    requireAllStores(storeScope, "promo");
    const when = text(formData, "when");
    if (when === "now" || when === "later") {
      // A promo with no sender would sit in the queue while saying it was sent (#544 point 6).
      const template = await getTemplate(crm, merchantId, uuid(formData, "templateId"));
      if (template && senderOffMessage(template.channel, senderModes())) throw new InputError(promoSenderOffText(template.channel));
      // "WhatsApp dan email" promises both channels, so it is refused while either cannot send (ADR-088, ADR-093).
      if (optionalUuid(formData, "emailTemplateId") && promoChannelOff("both")) throw new InputError(promoChannelOff("both")!);
    }
    const id = optionalUuid(formData, "id");
    const campaignId = await saveCampaign(
      crm,
      merchantId,
      id,
      {
        name: text(formData, "name"),
        segmentId: uuid(formData, "segmentId"),
        templateId: uuid(formData, "templateId"),
        emailTemplateId: optionalUuid(formData, "emailTemplateId"),
        voucherProgramId: optionalUuid(formData, "voucherProgramId"),
        holdoutPercent: whole(formData, "holdoutPercent", "Kelompok pembanding", 10),
        attributionDays: whole(formData, "attributionDays", "Jendela atribusi", 7),
      },
      access.membershipId,
    );
    if (when === "now") await scheduleCampaign(crm, merchantId, campaignId, new Date());
    if (when === "later") {
      const at = localDateTime(formData, "scheduledAt");
      if (!at) throw new InputError("Isi tanggal dan jam kirim.");
      await scheduleCampaign(crm, merchantId, campaignId, at);
    }
  });
}

export async function scheduleCampaignAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("campaign_scheduled", slug, "crm.campaign", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "promo");
    const campaign = await getCampaign(crm, merchantId, uuid(formData, "id"));
    if (campaign && senderOffMessage(campaign.channel, senderModes())) throw new InputError(promoSenderOffText(campaign.channel));
    if (campaign?.both && promoChannelOff("both")) throw new InputError(promoChannelOff("both")!);
    await scheduleCampaign(crm, merchantId, uuid(formData, "id"), localDateTime(formData, "scheduledAt") ?? new Date());
  });
}

export async function cancelCampaignAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("campaign_cancelled", slug, "crm.campaign", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "promo");
    await cancelCampaign(crm, merchantId, uuid(formData, "id"));
  });
}

export async function saveAutomationAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("automation_saved", slug, "crm.campaign", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "pesan otomatis");
    await saveAutomation(crm, merchantId, optionalUuid(formData, "id"), {
      name: text(formData, "name"),
      trigger: text(formData, "trigger") as AutomationTrigger,
      days: whole(formData, "days", "Jumlah hari", 0),
      templateId: uuid(formData, "templateId"),
      voucherProgramId: optionalUuid(formData, "voucherProgramId"),
      cooldownDays: whole(formData, "cooldownDays", "Jeda antar pesan", 30),
      isActive: checked(formData, "isActive"),
    });
  });
}

export async function toggleAutomationAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("automation_toggled", slug, "crm.campaign", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "pesan otomatis");
    await setAutomationActive(crm, merchantId, uuid(formData, "id"), text(formData, "active") === "true");
  });
}

// ---------------------------------------------------------------- Recommendations

export async function saveOfferRuleAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("offer_rule_saved", slug, "crm.write", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "aturan rekomendasi");
    const menu = await loadMenuIndex(getDb(), merchantId);
    const sources = formData.getAll("sources").map(String) as OrderSource[];
    const offerType = text(formData, "offerType") as OfferType;
    const trigger = text(formData, "trigger");
    const [triggerKind, triggerId] = trigger.includes(":") ? trigger.split(":") : ["any", ""];
    const optionId = text(formData, "offerOptionId");
    if (offerType === "upsize" && optionId && menu.options.find((o) => o.id === optionId)?.dishId !== triggerId) {
      throw new InputError("Pilihan ukuran harus milik menu yang memicu saran.");
    }
    await saveOfferRule(
      crm,
      merchantId,
      optionalUuid(formData, "id"),
      {
        name: text(formData, "name"),
        offerType,
        triggerDishId: triggerKind === "dish" ? triggerId : null,
        triggerCategoryId: triggerKind === "category" ? triggerId : null,
        minCartTotal: whole(formData, "minCartTotal", "Minimal isi keranjang", 0),
        offerDishId: offerType === "upsize" && triggerKind === "dish" ? triggerId : text(formData, "offerDishId"),
        offerOptionId: offerType === "upsize" ? text(formData, "offerOptionId") || null : null,
        headline: text(formData, "headline"),
        specialPrice: optionalWhole(formData, "specialPrice", "Harga spesial"),
        placements: formData.getAll("placements").map(String) as Placement[],
        sources: sources.length && sources.length < ORDER_SOURCES.length ? sources : null,
        priority: whole(formData, "priority", "Prioritas", 0),
        isActive: checked(formData, "isActive"),
      },
      {
        dishIds: new Set(menu.dishes.map((d) => d.id)),
        categoryIds: new Set(menu.categories.map((c) => c.id)),
        optionIds: new Set(menu.options.map((o) => o.id)),
      },
    );
  });
}

export async function toggleOfferRuleAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("offer_rule_toggled", slug, "crm.write", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "aturan rekomendasi");
    await setOfferRuleActive(crm, merchantId, uuid(formData, "id"), text(formData, "active") === "true");
  });
}

export async function deleteOfferRuleAction(slug: string, _prev: ActionState, formData: FormData) {
  return run("offer_rule_deleted", slug, "crm.write", async ({ crm, merchantId, storeScope }) => {
    requireAllStores(storeScope, "aturan rekomendasi");
    await deleteOfferRule(crm, merchantId, uuid(formData, "id"));
  });
}
