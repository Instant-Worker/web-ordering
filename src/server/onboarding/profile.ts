import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { NAME_MAX_LENGTH } from "@/server/menu/validation";
import { accessibleStoreIds } from "@/server/stores/access";
import { applyChannelState, channelSwitches, type ChannelState } from "@/server/stores/channel-answer";

/*
 * "Ceritakan usaha" (#159, artboard on-2): what the owner sells, how many stores they run and how
 * guests order. The answers set up the first store and are kept in `merchant_settings.extra.onboarding`
 * so Studio can shape its first screens (the menu editor opens as a table above 5 stores). Every
 * answer can be changed later where it lives: store name and channels on the store page.
 */

export const BUSINESS_TYPES = ["cafe", "restaurant", "bakery", "drinks", "warung", "other"] as const;
export const STORE_BANDS = ["1", "2-5", "6-20", "21+"] as const;
export const GUEST_CHANNELS = ["table_qr", "takeaway", "counter_only"] as const;

export type BusinessType = (typeof BUSINESS_TYPES)[number];
export type StoreBand = (typeof STORE_BANDS)[number];
export type GuestChannel = (typeof GUEST_CHANNELS)[number];

export interface BusinessProfile {
  businessType: BusinessType;
  storeBand: StoreBand;
  guestChannels: GuestChannel[];
  /** "Toko ini tidak melayani bawa pulang sama sekali": the only answer that switches takeaway off at the till. */
  noTakeaway: boolean;
  firstStoreName: string;
}

export interface StoredProfile extends Omit<BusinessProfile, "firstStoreName"> {
  /** "table" above 5 stores, as the design asks; the owner can switch any time. */
  menuView: "table" | "cards";
  answeredAt: string;
}

export class ProfileError extends Error {}

export const menuViewFor = (band: StoreBand): "table" | "cards" => (band === "6-20" || band === "21+" ? "table" : "cards");

/**
 * What the answers do to the first store's channels, through the rule "Cabang baru" uses too
 * (`channelSwitches`): the guest answer sets what guests order, Counter keeps both channels, and only
 * "no takeaway at all" switches takeaway off (PM decision on #355, after review 5566300215 of #206).
 * "Pesan di kasir saja" keeps both channels open to guests, dine in on the counter, while guests only
 * read the menu (`web_ordering_mode = 'view_only'`), so opening ordering later needs no other change.
 */
export function channelStateFor(answer: Pick<BusinessProfile, "guestChannels" | "noTakeaway">): ChannelState {
  const counterOnly = answer.guestChannels.includes("counter_only");
  const state = channelSwitches({
    dineIn: counterOnly || answer.guestChannels.includes("table_qr"),
    takeaway: counterOnly || answer.guestChannels.includes("takeaway"),
    noTakeaway: answer.noTakeaway,
  });
  // Dine in that guests do not order at a table is the cashier's: counter mode, as before #355.
  return counterOnly || !state.dineIn.dineInMode ? { ...state, dineIn: { ...state.dineIn, dineInMode: "counter" } } : state;
}

const oneOf = <T extends string>(list: readonly T[], value: unknown): T | null =>
  typeof value === "string" && (list as readonly string[]).includes(value) ? (value as T) : null;

/** Checks the posted answers. Throws ProfileError with the sentence to show. */
export function parseBusinessProfile(input: {
  businessType: unknown;
  storeBand: unknown;
  guestChannels: unknown[];
  noTakeaway?: unknown;
  firstStoreName: unknown;
}): BusinessProfile {
  const businessType = oneOf(BUSINESS_TYPES, input.businessType);
  if (!businessType) throw new ProfileError("Pilih jenis usaha.");
  const storeBand = oneOf(STORE_BANDS, input.storeBand);
  if (!storeBand) throw new ProfileError("Pilih jumlah cabang.");
  const channels = [...new Set(input.guestChannels.map((c) => oneOf(GUEST_CHANNELS, c)))];
  if (channels.includes(null)) throw new ProfileError("Cara pesan tidak dikenal.");
  const guestChannels = channels as GuestChannel[];
  if (guestChannels.length === 0) throw new ProfileError("Pilih minimal satu cara tamu memesan.");
  if (guestChannels.includes("counter_only") && guestChannels.length > 1) {
    throw new ProfileError("\"Pesan di kasir saja\" tidak bisa digabung dengan cara pesan lain.");
  }
  const noTakeaway = input.noTakeaway === true || input.noTakeaway === "on";
  if (noTakeaway && guestChannels.includes("takeaway")) {
    throw new ProfileError("\"Bawa pulang\" tidak bisa dipilih kalau toko tidak melayani bawa pulang sama sekali.");
  }
  const name = typeof input.firstStoreName === "string" ? input.firstStoreName.trim().replace(/\s+/g, " ") : "";
  if (!name) throw new ProfileError("Isi nama cabang pertama.");
  if (name.length > NAME_MAX_LENGTH) throw new ProfileError(`Nama cabang maksimal ${NAME_MAX_LENGTH} karakter.`);
  return { businessType, storeBand, guestChannels: GUEST_CHANNELS.filter((c) => guestChannels.includes(c)), noTakeaway, firstStoreName: name };
}

function readStored(extra: unknown): StoredProfile | null {
  const raw = typeof extra === "object" && extra !== null ? (extra as { onboarding?: unknown }).onboarding : undefined;
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const businessType = oneOf(BUSINESS_TYPES, r.businessType);
  const storeBand = oneOf(STORE_BANDS, r.storeBand);
  if (!businessType || !storeBand || typeof r.answeredAt !== "string") return null;
  const guestChannels = Array.isArray(r.guestChannels) ? GUEST_CHANNELS.filter((c) => (r.guestChannels as unknown[]).includes(c)) : [];
  return {
    businessType,
    storeBand,
    guestChannels,
    noTakeaway: r.noTakeaway === true,
    menuView: r.menuView === "table" ? "table" : "cards",
    answeredAt: r.answeredAt,
  };
}

type Db = Kysely<DB> | Transaction<DB>;

export async function getBusinessProfile(db: Db, merchantId: string): Promise<StoredProfile | null> {
  const row = await db.selectFrom("merchant_settings").select("extra").where("merchant_id", "=", merchantId).executeTakeFirst();
  return readStored(row?.extra);
}

/** The merchant's first store that still exists: the one sign-up created. */
export async function firstStore(db: Db, merchantId: string) {
  return db
    .selectFrom("stores")
    .select(["id", "name"])
    .where("merchant_id", "=", merchantId)
    .where("deleted_at", "is", null)
    .orderBy("created_at")
    .orderBy("id")
    .executeTakeFirst();
}

async function writeOnboarding(trx: Db, merchantId: string, value: StoredProfile) {
  await trx
    .updateTable("merchant_settings")
    .set({ extra: sql`coalesce(extra, '{}'::jsonb) || jsonb_build_object('onboarding', ${JSON.stringify(value)}::jsonb)` })
    .where("merchant_id", "=", merchantId)
    .execute();
}

/**
 * Saves the answers and applies them to the first store: its name, which channels it runs and whether
 * dine-in guests order from a table QR (`channelStateFor`), and whether guests may order online at all ("Pesan di kasir saja" makes the guest page
 * a menu to read). Saving again overwrites; nothing is added twice. Staff limited to some stores may
 * not answer for the whole business.
 */
export async function saveBusinessProfile(db: Kysely<DB>, actor: Actor, profile: BusinessProfile, now = new Date()): Promise<void> {
  if (await accessibleStoreIds(db, actor.merchantId, actor.membershipId)) {
    throw new ProfileError("Akun Anda hanya mengelola cabang tertentu. Minta pemilik usaha mengisi ini.");
  }
  await db.transaction().execute(async (trx) => {
    const settings = await trx
      .selectFrom("merchant_settings")
      .select(["extra", "web_ordering_mode"])
      .where("merchant_id", "=", actor.merchantId)
      .forUpdate()
      .executeTakeFirst();
    if (!settings) throw new ProfileError("Pengaturan usaha tidak ditemukan.");
    const store = await firstStore(trx, actor.merchantId);
    if (!store) throw new ProfileError("Belum ada cabang. Tambahkan cabang dulu.");
    const previous = readStored(settings.extra);

    const stored: StoredProfile = {
      businessType: profile.businessType,
      storeBand: profile.storeBand,
      guestChannels: profile.guestChannels,
      noTakeaway: profile.noTakeaway,
      menuView: menuViewFor(profile.storeBand),
      answeredAt: previous?.answeredAt ?? now.toISOString(),
    };
    await writeOnboarding(trx, actor.merchantId, stored);

    // Only a new or changed answer sets the channels and the e-menu setting (review 5566590589): the same
    // answer saved again, back from the next step, keeps what the owner changed on the store page since.
    const answerChanged =
      !previous ||
      previous.noTakeaway !== profile.noTakeaway ||
      previous.guestChannels.length !== profile.guestChannels.length ||
      previous.guestChannels.some((c, i) => c !== profile.guestChannels[i]);
    const webOrderingMode = profile.guestChannels.includes("counter_only") ? "view_only" : "order";
    if (answerChanged && settings.web_ordering_mode !== webOrderingMode) {
      await trx.updateTable("merchant_settings").set({ web_ordering_mode: webOrderingMode }).where("merchant_id", "=", actor.merchantId).execute();
    }
    if (store.name !== profile.firstStoreName) {
      await trx.updateTable("stores").set({ name: profile.firstStoreName, updated_at: now }).where("id", "=", store.id).where("merchant_id", "=", actor.merchantId).execute();
    }
    const channels = channelStateFor(profile);
    const { before, changed } = answerChanged ? await applyChannelState(trx, store.id, channels) : { before: [], changed: false };
    await audit(trx, actor, "merchant_settings", actor.merchantId, previous ?? undefined, {
      onboarding: stored,
      web_ordering_mode: answerChanged ? webOrderingMode : settings.web_ordering_mode,
    });
    if (store.name !== profile.firstStoreName) await audit(trx, actor, "stores", store.id, { name: store.name }, { name: profile.firstStoreName });
    if (changed) await audit(trx, actor, "store_channels", store.id, before, channels);
  });
}

/**
 * Hides the "Siap terima pesanan" card until "Tampilkan lagi". Kept apart from the answers, so a merchant that signed
 * up before "Ceritakan usaha" existed can hide it too. The first time wins.
 */
export async function hideSetupCard(db: Db, merchantId: string, now = new Date()): Promise<void> {
  await db
    .updateTable("merchant_settings")
    .set({ extra: sql`coalesce(extra, '{}'::jsonb) || jsonb_build_object('setupCardHiddenAt', ${now.toISOString()}::text)` })
    .where("merchant_id", "=", merchantId)
    .where(sql<boolean>`NOT (coalesce(extra, '{}'::jsonb) ? 'setupCardHiddenAt')`)
    .execute();
}

/**
 * "Sembunyikan" from Studio: the card is the business's, so only an account that manages every store
 * may hide it; a store manager is refused, as for the business answers (#332). False when refused.
 */
export async function hideSetupCardAs(db: Db, actor: Actor, now = new Date()): Promise<boolean> {
  if (await accessibleStoreIds(db, actor.merchantId, actor.membershipId)) return false;
  const wasHidden = (await setupCardHiddenAt(db, actor.merchantId)) !== null;
  await hideSetupCard(db, actor.merchantId, now);
  // Who hid the card for the whole business is in the settings log, under the key that moves (#336, review of #338).
  if (!wasHidden) await audit(db, actor, "merchant_settings", actor.merchantId, { setupCardHiddenAt: null }, { setupCardHiddenAt: now.toISOString() });
  return true;
}

/** "Tampilkan lagi" on Ringkasan: undoes the hide, with the same reach rule. False when refused. */
export async function showSetupCardAgain(db: Db, actor: Actor): Promise<boolean> {
  if (await accessibleStoreIds(db, actor.merchantId, actor.membershipId)) return false;
  const hiddenAt = await setupCardHiddenAt(db, actor.merchantId);
  await db
    .updateTable("merchant_settings")
    .set({ extra: sql`coalesce(extra, '{}'::jsonb) - 'setupCardHiddenAt'` })
    .where("merchant_id", "=", actor.merchantId)
    .execute();
  if (hiddenAt !== null) await audit(db, actor, "merchant_settings", actor.merchantId, { setupCardHiddenAt: hiddenAt }, { setupCardHiddenAt: null });
  return true;
}

/** When the owner hid the card, or null while it shows. */
export async function setupCardHiddenAt(db: Db, merchantId: string): Promise<string | null> {
  const row = await db.selectFrom("merchant_settings").select("extra").where("merchant_id", "=", merchantId).executeTakeFirst();
  const value = typeof row?.extra === "object" && row.extra !== null ? (row.extra as { setupCardHiddenAt?: unknown }).setupCardHiddenAt : undefined;
  return typeof value === "string" ? value : null;
}
