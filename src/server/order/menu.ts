import { stockSoldOut } from "@/server/counter/catalog";
import "server-only";
import { applyPayChannelSettings, orderGuestChannels, payChannelOfMethod } from "@/lib/payments/pay-channels";
import { availablePayChannels, savedPayChannelSettings } from "@/server/payments/pay-channels";
import { topSellerDishIds } from "@/server/robot/top-sellers";
import { webReceiptsFollowSetting } from "@/server/receipts/due";
import { whatsAppReceiptsAvailable } from "@/server/receipts/links";
import { brandCssVars, brandPalette, displayFontVar, type BrandPalette } from "@/lib/brand/palette";
import { getStoreBrand, type Brand } from "@/server/brand/read";
import { brandThemeVars } from "@/server/brand/theme-vars";
import { sql, type Kysely } from "kysely";
import { toArtKind } from "@/lib/menu/art-kind";
import type { DB } from "@/server/db/types";
import type { FormField } from "@/lib/ordering/forms";
import { getFeatured, listPairingRules, loadStoreSchedules } from "@/server/menu/highlights";
import { loadMenuTags } from "@/server/menu/tags";
import { buildModifierTree } from "./menu-tree";
import { loadModifierRows, NO_MODIFIERS } from "./modifier-rows";
import { loadGuestLayout, pickLanding, type GuestLanding } from "./landing";
import { getPublicGateway } from "@/server/payments/gateway";
import { payMethodOf } from "@/lib/payments/pay-methods";
import { payOnlineMethodsFor, payOnlineRangesFor } from "@/server/payments/pay/offers";
import { SERVANA_PAY, isGatewayOn } from "@/server/payments/providers";
import { payFirstRule } from "@/server/payments/methods";
import { dishBadges } from "@/server/promotions/engine";
import { loadLivePromotions, type LivePromotions } from "@/server/promotions/runtime";
import { storeOrderingState, type OrderingState } from "@/server/stores/availability";
import { BrokenFormError, loadFormFields } from "@/server/stores/forms";
import { localClock, rangesContain, type HoursRange } from "@/server/stores/hours";
import { offeredMethodCodes } from "@/lib/stores/method-order";
import { dineInModeOf, guestTiming, isPaymentTiming } from "@/lib/stores/channel-rules";
import { storesTakingCounterMoney } from "@/server/payments/counter-cash";
import { loadBuzzerRules } from "@/server/order/buzzer";
import { isCallStaffEnabled } from "@/server/robot/settings";
import type {
  AmountRange,
  GuestPayment,
  MenuCategory,
  MenuItem,
  MenuSnapshot,
  OrderEntry,
  PaymentChannel,
  ServiceMode,
  TenantConfig,
  TableServiceOptions,
  TenantTheme,
} from "@/types/ordering";

/** What the link a guest opened asks for, before it is checked against the database. */
export type EntryRequest =
  | { kind: "table"; qrToken: string }
  | { kind: "store"; storeCode: string; channel: "takeaway" }
  /** A store the guest picked on the merchant's own link; it orders like the plain link, at that store. */
  | { kind: "chosen"; storeCode: string }
  /** One of the store's order modes, such as room service (ADR-038). */
  | { kind: "mode"; storeCode: string; modeId: string }
  | { kind: "none" };

export interface OrderPage {
  tenant: TenantConfig;
  /** The menu priced for the first service mode. */
  menu: MenuSnapshot;
  /** The same menu priced for each service mode the guest can pick. */
  menus: Partial<Record<ServiceMode, MenuSnapshot>>;
  entry: OrderEntry;
  /** Whether guests can order now; the menu is shown either way. */
  ordering: OrderingState;
  /** The merchant's own link with several stores: the guest picks one before the menu. */
  needsStoreChoice: boolean;
  /** Whether this link opens the welcome page first; always "menu" for a table QR. */
  landing: GuestLanding;
  /** Server only: the brand this page wears and the theme from settings under it, so a page reads neither twice (ADR-049). */
  look: { brand: Brand | null; baseTheme: TenantTheme };
  /** The store the guest picked is no longer open to guests; the page sends them to choose again. */
  staleChoice: boolean;
  /** The table QR does not resolve (rotated, switched off, malformed): the page says so and takes no order (#647). */
  staleTable: boolean;
}

export type GuestChannel = "dine_in" | "takeaway";

const serviceModeOf: Record<GuestChannel, ServiceMode> = { dine_in: "DINE_IN", takeaway: "TAKEAWAY" };

/** Payment method codes Servana Order can show today; card and pay-at-counter wait for checkout. */
export const paymentChannelOf: Record<string, PaymentChannel> = {
  qris: "QRIS",
  gopay: "GOPAY",
  shopeepay: "SHOPEEPAY",
  dana: "DANA",
  ovo: "OVO",
  va_bca: "VIRTUAL_ACCOUNT",
  va_bni: "VIRTUAL_ACCOUNT",
  va_bri: "VIRTUAL_ACCOUNT",
  va_mandiri: "VIRTUAL_ACCOUNT",
  va_permata: "VIRTUAL_ACCOUNT",
  va_maybank: "VIRTUAL_ACCOUNT",
  va_cimb: "VIRTUAL_ACCOUNT",
  va_bsi: "VIRTUAL_ACCOUNT",
  va_muamalat: "VIRTUAL_ACCOUNT",
  va_bnc: "VIRTUAL_ACCOUNT",
  va_ocbc: "VIRTUAL_ACCOUNT",
  va_danamon: "VIRTUAL_ACCOUNT",
  card: "CARD",
};

/** Neutral colours for a merchant that has not chosen its own in `merchant_settings.extra.theme`. */
export const defaultTheme: TenantTheme = {
  primary: "#0b6477",
  primaryStrong: "#084856",
  accent: "#45dfb1",
  canvas: "#f1f8f8",
  surface: "#ffffff",
  ink: "#213a57",
  mutedInk: "#566262",
};

const QR_TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
/** Stands for a table QR whose token is malformed. Generated tokens are 22 characters, so none can match it. */
const DEAD_QR_TOKEN = "-";
const STORE_CODE = /^[A-Za-z0-9_-]{1,32}$/;
const MODE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads `?t=<qr token>`, `?store=<code>&channel=takeaway`, `?store=<code>&mode=<order mode id>` or
 * `?store=<code>` (a store picked on the merchant's link); anything else is the plain menu link.
 */
export function parseEntryRequest(params: URLSearchParams): EntryRequest {
  const token = params.get("t");
  // A `t` that is not a token (cut off, mistyped) is still a table QR that resolves to nothing, never the plain link (#647).
  if (token !== null) return { kind: "table", qrToken: QR_TOKEN.test(token) ? token : DEAD_QR_TOKEN };
  const storeCode = params.get("store");
  if (storeCode === null || !STORE_CODE.test(storeCode)) return { kind: "none" };
  const modeId = params.get("mode");
  if (modeId !== null) return MODE_ID.test(modeId) && !params.has("channel") ? { kind: "mode", storeCode, modeId: modeId.toLowerCase() } : { kind: "none" };
  const channel = params.get("channel");
  if (channel === "takeaway") return { kind: "store", storeCode, channel: "takeaway" };
  if (channel === null) return { kind: "chosen", storeCode };
  return { kind: "none" };
}

/** The entry kept in a cookie between pages. It holds only what the link held, so it is re-checked on every read. */
export function encodeEntryRequest(request: EntryRequest): string | null {
  if (request.kind === "table") return `t:${request.qrToken}`;
  if (request.kind === "store") return `s:${request.storeCode}:${request.channel}`;
  if (request.kind === "chosen") return `c:${request.storeCode}`;
  if (request.kind === "mode") return `m:${request.storeCode}:${request.modeId}`;
  return null;
}

export function decodeEntryRequest(value: string | undefined): EntryRequest {
  if (!value) return { kind: "none" };
  const [kind, first, second] = value.split(":");
  if (kind === "t" && first) return parseEntryRequest(new URLSearchParams({ t: first }));
  if (kind === "s" && first && second) return parseEntryRequest(new URLSearchParams({ store: first, channel: second }));
  if (kind === "c" && first && second === undefined) return parseEntryRequest(new URLSearchParams({ store: first }));
  if (kind === "m" && first && second) return parseEntryRequest(new URLSearchParams({ store: first, mode: second }));
  return { kind: "none" };
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** A merchant's theme from settings; any missing or malformed colour falls back to the default. */
export function readTheme(extra: unknown): TenantTheme {
  const theme = typeof extra === "object" && extra !== null ? (extra as { theme?: unknown }).theme : undefined;
  if (typeof theme !== "object" || theme === null) return defaultTheme;
  const result = { ...defaultTheme };
  for (const key of Object.keys(defaultTheme) as (keyof TenantTheme)[]) {
    const value = (theme as Record<string, unknown>)[key];
    if (typeof value === "string" && HEX.test(value)) result[key] = value;
  }
  return result;
}

/** What a table-QR guest may ask for, from the store's dine-in channel row. */
export function tableServiceOptions(
  row: { payment_timing: string | null; dine_in_mode: string | null; call_waiter_enabled: boolean; request_bill_enabled: boolean } | undefined,
  callStaffSwitch: boolean,
): TableServiceOptions {
  const tableQr = row !== undefined && dineInModeOf(row.dine_in_mode) === "table_qr";
  return {
    callWaiter: tableQr && (row?.call_waiter_enabled ?? false),
    // Kak Servi's «Panggil staf» sends the same call, so it needs the service and the branch's Studio switch (ROB-01d).
    callStaff: tableQr && (row?.call_waiter_enabled ?? false) && callStaffSwitch,
    requestBill: tableQr && (row?.request_bill_enabled ?? false),
    openBill: tableQr && row?.payment_timing === "open_bill",
  };
}

/** The dark colour a merchant with no saved brand already had under its own theme; it must not follow the new default (Laut Hijau). */
const LEGACY_SECONDARY = "#211c18";

/** A brand's colours on guest pages, over the merchant's theme from settings (`readTheme`). */
export function guestColors(brand: Brand | null, baseTheme: TenantTheme): { palette: BrandPalette; theme: TenantTheme } {
  // A main brand never saved keeps the colours the merchant set earlier in settings. A store's own colours go
  // over those, colour by colour, so the ones the store did not set stay what the page shows today (ADR-119).
  const own = brand?.stored || brand?.storeColors;
  const palette = brand?.stored
    ? brand.palette
    : brandPalette({
        primary: brand?.storeColors?.primary ?? baseTheme.primary,
        secondary: brand?.storeColors?.secondary ?? LEGACY_SECONDARY,
        accent: brand?.storeColors?.accent ?? baseTheme.accent,
      });
  // Guest buttons put white text on the primary, so they get the shade that reads at AA.
  const theme = own
    ? { ...baseTheme, primary: palette.primaryText, primaryStrong: palette.primaryStrong, accent: palette.accent }
    : baseTheme;
  return { palette, theme };
}

/** The refusal and the page sentence for a table QR that does not resolve (#647); the guest copy repeats it in `copy.ts`. */
export const TABLE_UNAVAILABLE_MESSAGE = "QR meja ini sudah tidak aktif. Minta QR baru ke kasir.";

export interface ResolvedEntry extends OrderEntry {
  storeName: string;
  channels: GuestChannel[];
  canSwitchStore: boolean;
  /** The order mode the link opened, ordering on its base channel; null for every other link. */
  mode: { id: string; name: string; formTemplateId: string } | null;
  /** The guest picked a store that is no longer open to guests; `storeId` is a fallback, not their pick. */
  staleChoice?: boolean;
  /** With `staleChoice`: the link was a table QR. The guest is told to ask for a new QR, never moved to the plain link (#647). */
  staleTable?: true;
  /** A table QR at a store whose dine in runs on the counter QR: the store's link, on purpose without the table. */
  tableQrAtCounter?: true;
}

/**
 * A store or mode link whose store, channel or mode is no longer orderable (code renamed, channel off or
 * cashier-only) is not swapped for the first other store: the guest is sent back to choose (#409).
 */
async function staleLink(db: Kysely<DB>, merchantId: string) {
  const entry = await resolveEntry(db, merchantId, { kind: "none" });
  return entry && { ...entry, staleChoice: true };
}

/**
 * Turns the link into a store and the channels a guest may order on. A table QR means dine in at that
 * table, unless the store takes dine in on the counter QR, where it opens the store's link. A takeaway link means takeaway at that store. A store picked on the merchant's link
 * opens that store with the channels that need no table. The plain link (or a QR that was rotated or
 * switched off, or a picked store that closed) opens the merchant's first store the same way.
 */
/** Same as PHOTOS_PER_DISH in menu/photo.ts, which is not imported here because it pulls in sharp. */
const GALLERY_MAX_IMAGES = 6;

export async function resolveEntry(db: Kysely<DB>, merchantId: string, request: EntryRequest): Promise<ResolvedEntry | null> {
  const stores = db
    .selectFrom("stores as s")
    .where("s.merchant_id", "=", merchantId)
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null);

  if (request.kind === "table") {
    const table = await stores
      .innerJoin("dining_tables as t", "t.store_id", "s.id")
      .innerJoin("store_channels as c", (join) => join.onRef("c.store_id", "=", "s.id").on("c.channel", "=", "dine_in"))
      .select(["s.id as storeId", "s.code as storeCode", "s.name as storeName", "t.id as tableId", "t.code as tableCode", "t.area", "c.dine_in_mode"])
      .where("t.qr_token", "=", request.qrToken)
      .where("t.is_active", "=", true)
      .where("c.is_enabled", "=", true)
      .where("c.guest_ordering", "=", true)
      .executeTakeFirst();
    // A store that moved dine in to the counter QR keeps its old table QRs on the tables. They open the
    // store's own link, as the Studio preview shows (#139): counter dine in, no table, no open bill.
    if (table?.dine_in_mode === "counter") {
      const storeLink = await resolveEntry(db, merchantId, { kind: "chosen", storeCode: table.storeCode });
      return storeLink && { ...storeLink, tableQrAtCounter: true };
    }
    if (table) {
      return {
        storeId: table.storeId,
        storeCode: table.storeCode,
        storeName: table.storeName,
        table: { id: table.tableId, code: table.tableCode, area: table.area },
        channels: ["dine_in"],
        canSwitchStore: false,
        mode: null,
      };
    }
    const stale = await staleLink(db, merchantId);
    return stale && { ...stale, staleTable: true };
  }

  if (request.kind === "store") {
    const store = await stores
      .innerJoin("store_channels as c", "c.store_id", "s.id")
      .select(["s.id", "s.code", "s.name"])
      .where("s.code", "=", request.storeCode)
      .where("c.channel", "=", request.channel)
      .where("c.is_enabled", "=", true)
      .where("c.guest_ordering", "=", true)
      .executeTakeFirst();
    if (store) {
      return { storeId: store.id, storeCode: store.code, storeName: store.name, table: null, channels: [request.channel], canSwitchStore: false, mode: null };
    }
    return staleLink(db, merchantId);
  }

  if (request.kind === "mode") {
    // The mode orders on its base channel, so that channel must be on at the store as well.
    const mode = await stores
      .innerJoin("store_order_modes as m", (join) => join.onRef("m.store_id", "=", "s.id").onRef("m.merchant_id", "=", "s.merchant_id"))
      .innerJoin("store_channels as c", (join) => join.onRef("c.store_id", "=", "s.id").onRef("c.channel", "=", "m.base_channel"))
      .select(["s.id", "s.code", "s.name", "m.id as modeId", "m.name as modeName", "m.base_channel", "m.form_template_id"])
      .where("s.code", "=", request.storeCode)
      .where("m.id", "=", request.modeId)
      .where("m.is_enabled", "=", true)
      .where("c.is_enabled", "=", true)
      .where("c.guest_ordering", "=", true)
      .executeTakeFirst();
    if (mode) {
      return {
        storeId: mode.id,
        storeCode: mode.code,
        storeName: mode.name,
        table: null,
        channels: [mode.base_channel as GuestChannel],
        canSwitchStore: false,
        mode: { id: mode.modeId, name: mode.modeName, formTemplateId: mode.form_template_id },
      };
    }
    return staleLink(db, merchantId);
  }

  const rows = await stores
    // Only channels guests may order themselves; one that is the cashier's alone (`guest_ordering`
    // false, PM decision on #355) is not offered on any guest link.
    .leftJoin("store_channels as c", (join) => join.onRef("c.store_id", "=", "s.id").on("c.is_enabled", "=", true).on("c.guest_ordering", "=", true))
    .select(["s.id", "s.code", "s.name", "c.channel", "c.dine_in_mode"])
    .orderBy("s.code")
    .execute();
  if (!rows.length) return null;
  const linkChannels = (storeId: string) => guestLinkChannels(rows.filter((row) => row.id === storeId));
  // The picked store; else the first store a guest can order from on this link; without one, the first
  // store as a menu to read. A picked store that has since closed for good is not swapped for another
  // one quietly: `staleChoice` sends the guest back to choose.
  const picked = request.kind === "chosen" ? rows.find((row) => row.code === request.storeCode) : undefined;
  const first = picked ?? rows.find((row) => linkChannels(row.id).length > 0) ?? rows[0];
  const canSwitchStore = new Set(rows.map((row) => row.id)).size > 1;
  return {
    storeId: first.id,
    storeCode: first.code,
    storeName: first.name,
    table: null,
    channels: linkChannels(first.id),
    canSwitchStore,
    mode: null,
    staleChoice: request.kind === "chosen" && !picked,
  };
}

/**
 * Whether an order on this entry and channel skips the store's "Wajib isi nama / nomor HP" (ADR-018
 * amendment): a guest at a table, or dine in from a table QR at a counter dine-in store (#139), whom the
 * store can see in the room. Takeaway from that same link is not: the QR identifies nothing about who
 * collects it, and the WhatsApp receipt and CRM need the phone (review 5569016274 of #382).
 */
export function contactExempt(entry: Pick<ResolvedEntry, "table" | "tableQrAtCounter">, channel: GuestChannel): boolean {
  return entry.table !== null || (entry.tableQrAtCounter === true && channel === "dine_in");
}

/**
 * The modes a guest page offers, and among them the ones exempt from the store's contact rules
 * (`contactExempt`). Both come from one list: the channels a guest can order on, or every channel of
 * the entry when none can be (#201). So the page never names an exempt mode it does not offer
 * (review 5573077275 of #432).
 */
export function offeredModes(
  entry: Pick<ResolvedEntry, "table" | "tableQrAtCounter">,
  channels: readonly GuestChannel[],
  orderable: readonly GuestChannel[],
): { serviceModes: ServiceMode[]; contactExemptModes: ServiceMode[] } {
  const offered = orderable.length ? orderable : channels;
  return {
    serviceModes: offered.map((channel) => serviceModeOf[channel]),
    contactExemptModes: offered.filter((channel) => contactExempt(entry, channel)).map((channel) => serviceModeOf[channel]),
  };
}

/**
 * The channels a guest can order on from a store's link with no table, given the store's channel rows
 * that are enabled and open to guests (`is_enabled` and `guest_ordering`). Dine in at a table-QR store needs the table's QR, so only counter dine in counts.
 * The store picker uses the same rule, so a store it shows as open is one the guest can order from.
 */
export function guestLinkChannels(rows: { channel: string | null; dine_in_mode: string | null }[]): GuestChannel[] {
  const channels: GuestChannel[] = [];
  for (const row of rows) {
    if (row.channel === "dine_in" && row.dine_in_mode === "counter") channels.push("dine_in");
    if (row.channel === "takeaway") channels.push("takeaway");
  }
  return channels.sort((a, b) => (a === "dine_in" ? -1 : b === "dine_in" ? 1 : 0));
}

/** One payment method a store offers on a channel, with the order totals it accepts. */
export interface MethodOffer {
  code: string;
  range: AmountRange;
}

/**
 * The payment methods a store offers guests on one channel, in the store's order: its own list when it
 * has one, else every method the merchant turned on, sorted by the channel's own order when Studio set
 * one (#122). Only methods the merchant has on and the catalog keeps active are returned.
 */
export async function loadMethodOffers(db: Kysely<DB>, merchantId: string, storeId: string, channel: GuestChannel): Promise<MethodOffer[]> {
  const merchantCodes = (
    await db
      .selectFrom("merchant_payment_methods as m")
      .innerJoin("payment_methods as p", "p.code", "m.payment_method_code")
      .select("m.payment_method_code as code")
      .where("m.merchant_id", "=", merchantId)
      .where("m.is_enabled", "=", true)
      .where("p.is_active", "=", true)
      .orderBy("p.code")
      .execute()
  ).map((row) => row.code);

  const storeRows = await db
    .selectFrom("store_payment_methods as sp")
    .innerJoin("merchant_payment_methods as m", "m.id", "sp.merchant_payment_method_id")
    .select(["m.payment_method_code as code", "sp.is_enabled", "sp.channels", "sp.min_amount", "sp.max_amount"])
    .where("sp.store_id", "=", storeId)
    .where("m.merchant_id", "=", merchantId)
    .orderBy("sp.sort_order")
    .execute();

  const channelOrder = await db
    .selectFrom("store_channels as c")
    .innerJoin("stores as s", "s.id", "c.store_id")
    .select("c.payment_method_order")
    .where("c.store_id", "=", storeId)
    .where("s.merchant_id", "=", merchantId)
    .where("c.channel", "=", channel)
    .executeTakeFirst();

  // The store's own list of pay channels (Studio, PAY-10): off channels are left out, the rest follow its order.
  const saved = await savedPayChannelSettings(db, merchantId, storeId);

  // A store with no rows of its own takes every method the merchant turned on.
  const offers = offeredMethodCodes({
    storeRows: storeRows.map((row) => ({ code: row.code, isEnabled: row.is_enabled, channels: row.channels })),
    merchantCodes,
    channel,
    order: channelOrder?.payment_method_order,
  })
    .map((code) => {
      const row = storeRows.find((r) => r.code === code);
      return { code, range: { min: row?.min_amount == null ? null : Number(row.min_amount), max: row?.max_amount == null ? null : Number(row.max_amount) } };
    });
  const offered = applyPayChannelSettings(offers, saved.length ? saved : null);
  // A merchant on Servana Pay switches online methods per store in Studio, and Pay is where those switches live.
  // Online methods follow them; cash and card at the till do not come from the gateway and stay.
  if ((await isGatewayOn(db, merchantId))?.providerCode !== SERVANA_PAY) return offered;
  const online = await payOnlineMethodsFor(merchantId, storeId);
  const payRanges = await payOnlineRangesFor(merchantId, storeId);
  // A channel the platform does not offer (card, owner 14 Nov 2026) is not shown even if a store saved it on or Pay has it switched on.
  const available = await availablePayChannels(db, merchantId);
  return offered
    .filter((offer) => {
      if (!paymentChannelOf[offer.code]) return true;
      const channel = payChannelOfMethod(offer.code);
      if (channel && !available.has(channel)) return false;
      const payMethod = payMethodOf(offer.code);
      return payMethod !== null && online.has(payMethod);
    })
    // The gateway's own limits and the one set for the store in Pay count too, next to the range from the order catalog: the stricter wins.
    .map((offer) => {
      const payRange = payRanges.get(payMethodOf(offer.code) ?? "");
      if (!payRange) return offer;
      const min = payRange.min === null ? offer.range.min : offer.range.min === null ? payRange.min : Math.max(offer.range.min, payRange.min);
      const max = payRange.max === null ? offer.range.max : offer.range.max === null ? payRange.max : Math.min(offer.range.max, payRange.max);
      return { ...offer, range: { min, max } };
    });
}

/**
 * The payment channels checkout shows. `usable` leaves out methods the connected gateway cannot take,
 * so a guest is never offered a channel that cannot be paid.
 */
async function loadPaymentChannels(
  db: Kysely<DB>,
  merchantId: string,
  storeId: string,
  channel: GuestChannel,
  usable: (code: string) => boolean,
  /** An online gateway is on, so a guest can choose between paying online and at the cashier. */
  gatewayOn: boolean,
) {
  const result: PaymentChannel[] = [];
  const banks: string[] = [];
  const ranges = new Map<PaymentChannel, AmountRange[]>();
  for (const { code, range } of await loadMethodOffers(db, merchantId, storeId, channel)) {
    const mapped = paymentChannelOf[code];
    if (!mapped || !usable(code)) continue;
    if (code.startsWith("va_")) banks.push(code.slice(3));
    if (!result.includes(mapped)) result.push(mapped);
    ranges.set(mapped, [...(ranges.get(mapped) ?? []), range]);
  }
  // Several banks share the virtual account channel; the guest can pay when any one of them accepts the
  // total, so each method keeps its own range (10k-50k and 100k-200k do not accept 75k). A channel with
  // an unbounded method has no limit at all.
  const limits: Partial<Record<PaymentChannel, AmountRange[]>> = {};
  for (const [channel, list] of ranges) {
    if (!list.some((r) => r.min === null && r.max === null)) limits[channel] = list;
  }
  // "Bayar di kasir" (CASHAC) beside the online channels, always on as the fallback (owner, 13 Nov 2026), while an online gateway is on
  // and the till can take the money (otherwise the channel is already paid at the counter, or refused).
  const saved = await savedPayChannelSettings(db, merchantId, storeId);
  const counterOn = Boolean(gatewayOn) && (await storesTakingCounterMoney(db, merchantId, [storeId])).has(storeId);
  return { channels: orderGuestChannels(result, saved, counterOn), limits, banks };
}

const tones: MenuItem["artworkTone"][] = ["terracotta", "gold", "sage", "plum"];
const variants: MenuItem["animationVariant"][] = ["drift", "lift", "glow"];


/** The menu one store sells on one channel: its prices, availability, customizations and photos. */
export async function loadMenuSnapshot(
  db: Kysely<DB>,
  merchantId: string,
  storeId: string,
  channel: GuestChannel,
  now: Date = new Date(),
  /** The merchant's live promos, loaded once per page; without them no dish shows a promo. */
  promotions: LivePromotions | null = null,
): Promise<MenuSnapshot> {
  const [settings, store, schedules, featured, pairings, topSellers] = await Promise.all([
    db.selectFrom("effective_store_settings").select("sold_out_display").where("store_id", "=", storeId).executeTakeFirst(),
    db.selectFrom("stores").select("timezone").where("id", "=", storeId).executeTakeFirst(),
    loadStoreSchedules(db, merchantId, storeId),
    getFeatured(db, merchantId, storeId),
    listPairingRules(db, merchantId),
    topSellerDishIds(db, merchantId, storeId, now),
  ]);
  const hideSoldOut = settings?.sold_out_display === "hide";
  const clock = localClock(now, store?.timezone ?? "Asia/Jakarta");
  // A category or dish with a schedule is on the menu only inside it (breakfast until 11:00, say).
  const onSchedule = (ranges: HoursRange[] | undefined) => !ranges?.length || rangesContain(ranges, clock);

  const dishRows = await db
    .selectFrom("dishes as d")
    .innerJoin("category_dishes as cd", "cd.dish_id", "d.id")
    .innerJoin("categories as c", "c.id", "cd.category_id")
    .leftJoin("store_dish_prices as p", (join) =>
      join.onRef("p.dish_id", "=", "d.id").on("p.store_id", "=", storeId).on("p.channel", "=", channel),
    )
    .leftJoin("store_stock as st", (join) => join.onRef("st.dish_id", "=", "d.id").on("st.store_id", "=", storeId))
    .select([
      "d.id",
      "d.name",
      "d.description",
      "d.name_en",
      "d.description_en",
      "d.base_price",
      "d.track_stock",
      "c.id as categoryId",
      "c.name as categoryName",
      "c.name_en as categoryNameEn",
      "c.art_kind as categoryArtKind",
      "p.price",
      "p.is_available",
      "st.qty_on_hand",
      "st.auto_sold_out",
    ])
    .where("d.merchant_id", "=", merchantId)
    .where("c.merchant_id", "=", merchantId)
    .where("d.deleted_at", "is", null)
    .where("d.is_active", "=", true)
    .where("d.kind", "=", "item")
    // Sold only at the till, where a cashier types its price; placement refuses it too (place.ts).
    .where("d.is_open_price", "=", false)
    // Not sold at this store (#421): left off, not shown as sold out; placement refuses it (catalog.ts).
    .where(({ not, exists, selectFrom }) =>
      not(exists(selectFrom("store_dish_not_sold as ns").select("ns.dish_id").whereRef("ns.dish_id", "=", "d.id").where("ns.store_id", "=", storeId))),
    )
    .orderBy("c.sort_order")
    .orderBy("c.name")
    .orderBy("c.id")
    .orderBy("cd.sort_order")
    .orderBy("d.name")
    .execute();

  // A dish listed in several categories shows once, in the first; the guest cart keys lines by dish id.
  // An off-schedule category is left out, so a dish it shares with another category shows there instead.
  const seen = new Set<string>();
  const dishes = dishRows
    .filter((row) => onSchedule(schedules.categories.get(row.categoryId)))
    .filter((row) => (seen.has(row.id) ? false : (seen.add(row.id), true)));
  const dishIds = dishes.map((row) => row.id);

  const [modifiers, photos, labels] = dishIds.length
    ? await Promise.all([
        loadModifierRows(db, merchantId, dishIds, { storeId, channel }, { images: true }),
        db
          .selectFrom("dish_images as i")
          .innerJoin("dishes as d", "d.id", "i.dish_id")
          .select(["i.dish_id", "i.url", "i.alt", "i.is_animated", "i.still_url", "i.is_primary", "i.duration_ms"])
          .where("d.merchant_id", "=", merchantId)
          .where("i.dish_id", "in", dishIds)
          .orderBy("i.dish_id")
          .orderBy("i.sort_order")
          .orderBy("i.id")
          .execute(),
        loadMenuTags(db, merchantId, dishIds),
      ])
    : [NO_MODIFIERS, [], { tags: [], byDish: new Map<string, string[]>() }];

  // Cover first (the primary photo, whatever its sort_order), then the rest by sort_order (ORD2-12b).
  const photosByDish = new Map<string, typeof photos>();
  for (const photo of photos) photosByDish.set(photo.dish_id, [...(photosByDish.get(photo.dish_id) ?? []), photo]);
  const photoByDish = new Map<string, (typeof photos)[number]>();
  for (const [dishId, list] of photosByDish) {
    const cover = list.find((photo) => photo.is_primary);
    if (!cover) continue;
    photoByDish.set(dishId, cover);
    photosByDish.set(dishId, [cover, ...list.filter((photo) => photo !== cover)].slice(0, GALLERY_MAX_IMAGES));
  }
  // Every category a dish is in, as checkout matches promo targets, not only the one it is shown under.
  const categoriesOf = new Map<string, string[]>();
  for (const row of dishRows) categoriesOf.set(row.id, [...(categoriesOf.get(row.id) ?? []), row.categoryId]);
  const badges = promotions
    ? dishBadges(
        promotions.rules,
        dishes.map((row) => ({ id: row.id, categoryIds: categoriesOf.get(row.id) ?? [], price: Number(row.price ?? row.base_price) })),
        { storeId, channel, clock },
        promotions.usage,
      )
    : new Map();

  const categories: MenuCategory[] = [];
  const menuItems: MenuItem[] = [];
  for (const [index, row] of dishes.entries()) {
    // Every level the guest may send (#364). A required choice with too few options left, at any level,
    // cannot be completed, so the dish cannot be ordered.
    const { groups: modifierGroups, complete: choicesComplete } = buildModifierTree(row.id, modifiers, modifiers.maxDepth);
    const soldOut = stockSoldOut({ trackStock: row.track_stock, autoSoldOut: row.auto_sold_out ?? true, qtyOnHand: row.qty_on_hand === null ? null : Number(row.qty_on_hand) });
    const available = row.is_available !== false && !soldOut && choicesComplete && onSchedule(schedules.dishes.get(row.id));
    if (!available && hideSoldOut) continue;

    if (!categories.some((category) => category.id === row.categoryId)) {
      categories.push({ id: row.categoryId, name: row.categoryName, nameEn: row.categoryNameEn ?? undefined, section: row.categoryName });
    }
    const photo = photoByDish.get(row.id);
    menuItems.push({
      id: row.id,
      tenantId: merchantId,
      categoryId: row.categoryId,
      section: row.categoryName,
      name: row.name,
      nameEn: row.name_en ?? undefined,
      description: row.description ?? undefined,
      descriptionEn: row.description_en ?? undefined,
      priceRupiah: Number(row.price ?? row.base_price),
      artworkTone: tones[categories.length % tones.length],
      imageSrc: photo ? (photo.is_animated && photo.still_url ? photo.still_url : photo.url) : "",
      animatedImageSrc: photo?.is_animated ? photo.url : undefined,
      images: photosByDish.get(row.id)?.map((image) => ({
        still: image.is_animated && image.still_url ? image.still_url : image.url,
        animated: image.is_animated ? image.url : undefined,
        durationMs: image.is_animated ? (image.duration_ms ?? undefined) : undefined,
        alt: image.alt || row.name,
      })),
      imageAlt: photo?.alt || row.name,
      imageSource: "MERCHANT",
      hasDishPhoto: Boolean(photo),
      // Only a dish whose category picked a kind carries it; the rest read "umum" (ORD2-15b).
      ...(row.categoryArtKind !== "umum" ? { artKind: toArtKind(row.categoryArtKind) } : {}),
      animationVariant: variants[index % variants.length],
      available,
      modifierGroups,
      promo: badges.has(row.id) ? { name: badges.get(row.id)!.name, priceRupiah: badges.get(row.id)!.price } : undefined,
      tagIds: labels.byDish.get(row.id) ?? [],
    });
  }
  // Only labels on a dish this menu shows, so a filter chip never leads to an empty list.
  const shownTagIds = new Set(menuItems.flatMap((item) => item.tagIds ?? []));

  return {
    id: `db:${storeId}:${channel}`,
    tenantId: merchantId,
    source: "DATABASE",
    categories: [{ id: "all", name: "All" }, ...categories],
    menuItems,
    featuredMenuItemIds: featured.dishIds.filter((id) => menuItems.some((item) => item.id === id)),
    topSellerItemIds: topSellers.filter((id) => menuItems.some((item) => item.id === id)),
    pairingRules: pairings.flatMap((rule) => {
      const nameOf = (id: string) => categories.find((category) => category.id === id)?.section;
      const whenSection = nameOf(rule.whenCategoryId);
      const suggestSections = rule.suggestCategoryIds.map(nameOf).filter((name): name is string => Boolean(name));
      const suggestCategoryIds = rule.suggestCategoryIds.filter((id) => nameOf(id));
      return whenSection && suggestSections.length
        ? [{ whenSection, suggestSections, whenCategoryId: rule.whenCategoryId, suggestCategoryIds }]
        : [];
    }),
    tags: labels.tags.filter((tag) => shownTagIds.has(tag.id)),
  };
}

/**
 * The first screen a guest link opens, decided where the link lands (`/order/<merchant>`). An unknown
 * merchant goes to the menu, which shows the not-found page as before.
 */
export async function entryLanding(db: Kysely<DB>, merchantSlug: string, request: EntryRequest, viaPicker: boolean): Promise<GuestLanding> {
  if (request.kind === "table" || viaPicker) return "menu";
  const merchant = await db
    .selectFrom("merchants")
    .select("id")
    .where("slug", "=", merchantSlug)
    .where("status", "=", "active")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!merchant) return "menu";
  const entry = await resolveEntry(db, merchant.id, request);
  if (!entry) return "menu";
  const needsStoreChoice = request.kind === "none" && entry.canSwitchStore;
  const layout = await loadGuestLayout(db, merchant.id, needsStoreChoice ? null : entry.storeId);
  return pickLanding({ request, viaPicker, landing: layout.landing });
}

/**
 * The store's rules for a guest's checkout, from Studio:
 * - what checkout away from a table must ask for, "Wajib isi nama" and "Wajib isi nomor HP" (name off by
 *   default since 0053);
 * - "Jumlah maksimal per item", so the page caps its buttons with the same number the server checks (#216);
 * - "Tamu boleh menulis catatan untuk dapur", so the page hides the note field the server would refuse (#367);
 * - whether a paid order's struk goes to the guest's WhatsApp: "Kirim struk digital lewat" is WhatsApp
 *   and WhatsApp can send, as `dueReceipts` decides (#592), so checkout can say so under the number.
 */
export async function guestCheckoutRules(
  db: Kysely<DB>,
  storeId: string,
): Promise<{ name: boolean; phone: boolean; showName: boolean; showPhone: boolean; maxQtyPerItem: number | null; itemNotes: boolean; whatsAppReceipt: boolean }> {
  const row = await db
    .selectFrom("effective_store_settings")
    .select(["require_name", "require_phone", "max_qty_per_item", "allow_item_notes", "receipt_channel"])
    .where("store_id", "=", storeId)
    .executeTakeFirst();
  // Whether checkout asks at all, read in code like the buzzer (ADR-050): the store's choice over the merchant's.
  const shown = await db
    .selectFrom("stores as st")
    .innerJoin("merchant_settings as ms", "ms.merchant_id", "st.merchant_id")
    .leftJoin("store_settings as ss", "ss.store_id", "st.id")
    .select([sql<boolean>`coalesce(ss.show_name, ms.show_name)`.as("name"), sql<boolean>`coalesce(ss.show_phone, ms.show_phone)`.as("phone")])
    .where("st.id", "=", storeId)
    .executeTakeFirst();
  const showName = shown?.name ?? true;
  const showPhone = shown?.phone ?? true;
  return {
    // A hidden field is never required, whatever "Wajib isi" says (Studio refuses that combination too).
    name: showName && (row?.require_name ?? false),
    phone: showPhone && (row?.require_phone ?? false),
    showName,
    showPhone,
    maxQtyPerItem: row?.max_qty_per_item ?? null,
    itemNotes: row?.allow_item_notes ?? true,
    whatsAppReceipt: row?.receipt_channel === "whatsapp" && webReceiptsFollowSetting() && whatsAppReceiptsAvailable(),
  };
}

/** Everything a guest page needs for one merchant, or null when the merchant or its stores are not open to guests. */
export async function loadOrderPage(db: Kysely<DB>, merchantSlug: string, request: EntryRequest): Promise<OrderPage | null> {
  const merchant = await db
    .selectFrom("merchants as m")
    .leftJoin("merchant_settings as s", "s.merchant_id", "m.id")
    .select(["m.id", "m.name", "m.slug", "s.extra"])
    .where("m.slug", "=", merchantSlug)
    .where("m.status", "=", "active")
    .where("m.deleted_at", "is", null)
    .executeTakeFirst();
  if (!merchant) return null;

  const entry = await resolveEntry(db, merchant.id, request);
  if (!entry) return null;
  // A store with no channel on this link (an e-menu, or table QR only) is priced on a channel it really
  // has, dine in first, so the e-menu shows the prices its guests will pay at the table.
  const priceChannel =
    entry.channels[0] ??
    (
      await db
        .selectFrom("store_channels")
        .select("channel")
        .where("store_id", "=", entry.storeId)
        .where("is_enabled", "=", true)
        .where("channel", "in", ["dine_in", "takeaway"])
        .orderBy("channel")
        .executeTakeFirst()
    )?.channel ??
    "takeaway";
  // Prices differ per channel, so each mode the guest can switch to gets its own priced menu.
  const menuChannels: GuestChannel[] = entry.channels.length ? entry.channels : [priceChannel];

  const now = new Date();
  // The merchant's own gateway account (ADR-034); without one, pay-first channels are paid at the counter.
  const [gateway, payFirst, promotions] = await Promise.all([
    getPublicGateway(db, merchant.id),
    payFirstRule(db, merchant.id),
    loadLivePromotions(db, merchant.id),
  ]);
  const needsStoreChoice = request.kind === "none" && entry.canSwitchStore;
  const [menuList, payment, storeState, brand, store, channelRows, layout, contact, buzzer, callStaffSwitch] = await Promise.all([
    Promise.all(menuChannels.map((channel) => loadMenuSnapshot(db, merchant.id, entry.storeId, channel, now, promotions))),
    // The same rule as placement and the Studio checks: with the gateway on, only what it can take (as
    // placement filters); without it the guest pays at the counter and no online channel is offered.
    loadPaymentChannels(db, merchant.id, entry.storeId, priceChannel, payFirst.accepts, payFirst.gatewayName !== null),
    storeOrderingState(db, entry.storeId, now),
    // The store's brand (ADR-049); the merchant's link waiting for a store choice wears the main brand.
    getStoreBrand(db, merchant.id, needsStoreChoice ? null : entry.storeId),
    db.selectFrom("stores").select("cover_url").where("id", "=", entry.storeId).executeTakeFirst(),
    db
      .selectFrom("store_channels")
      .select(["channel", "payment_timing", "dine_in_mode", "call_waiter_enabled", "request_bill_enabled", "form_template_id"])
      .where("store_id", "=", entry.storeId)
      .execute(),
    // Before a store is picked, the merchant's own layout applies.
    loadGuestLayout(db, merchant.id, needsStoreChoice ? null : entry.storeId),
    guestCheckoutRules(db, entry.storeId),
    loadBuzzerRules(db, merchant.id, entry.storeId),
    isCallStaffEnabled(db, merchant.id, entry.storeId),
  ]);
  const menus: Partial<Record<ServiceMode, MenuSnapshot>> = {};
  menuChannels.forEach((channel, index) => {
    menus[serviceModeOf[channel]] = menuList[index];
  });
  // Open bill needs the table's QR; from any other link the guest pays at the counter.
  const guestPayment: Partial<Record<ServiceMode, GuestPayment>> = {};
  // Without the gateway a pay-first channel is paid at the counter for now, as placement does (ADR-034).
  // A channel paid at the till, either way, needs a till that can take money; otherwise the guest cannot
  // order on it (guestTiming, #201).
  const storedTiming = (channel: GuestChannel) => {
    const stored = channelRows.find((row) => row.channel === channel)?.payment_timing;
    return isPaymentTiming(stored) ? stored : "pay_per_order";
  };
  // Every channel that ends up paid at the till needs it; only channels paid online first do not.
  const tillOn =
    gateway && entry.channels.every((channel) => storedTiming(channel) === "pay_per_order")
      ? true
      : (await storesTakingCounterMoney(db, merchant.id, [entry.storeId])).has(entry.storeId);
  const orderable: GuestChannel[] = [];
  for (const channel of entry.channels) {
    const timing = guestTiming(storedTiming(channel), Boolean(gateway), tillOn);
    if (timing === null) continue;
    orderable.push(channel);
    guestPayment[serviceModeOf[channel]] =
      timing === "pay_at_counter" ? "counter" : timing === "open_bill" ? (entry.table ? "bill" : "counter") : "online";
  }
  // The first menu and the payment methods follow the first channel the guest can order on, so a link
  // with one channel blocked never ships methods priced for it (nit of review 5566869963 of #201).
  const firstChannel = orderable[0] ?? priceChannel;
  const modes = offeredModes(entry, entry.channels, orderable);
  const menu = (orderable.length ? menus[serviceModeOf[firstChannel]] : undefined) ?? menuList[0];
  const shownPayment =
    firstChannel === priceChannel ? payment : await loadPaymentChannels(db, merchant.id, entry.storeId, firstChannel, payFirst.accepts, payFirst.gatewayName !== null);
  // No channel this link can order through: the menu is still shown, as an e-menu. When the link has
  // channels but none can take payment, it says so (the guest is told to order at the cashier).
  const ordering: OrderingState = !entry.channels.length
    ? { ...storeState, mode: "view_only" }
    : !orderable.length
      ? { mode: storeState.mode, open: false, reason: "no_payment" }
      : storeState;
  // The questions checkout asks on each mode: the order mode's form, else the channel's own (ADR-038).
  const forms: Partial<Record<ServiceMode, FormField[]>> = {};
  for (const channel of entry.channels) {
    const templateId = entry.mode?.formTemplateId ?? channelRows.find((row) => row.channel === channel)?.form_template_id;
    if (!templateId) continue;
    try {
      const fields = await loadFormFields(db, merchant.id, templateId);
      if (fields?.length) forms[serviceModeOf[channel]] = fields;
    } catch (error) {
      if (!(error instanceof BrokenFormError)) throw error;
      // The menu still opens; placing the order is refused with form_unavailable (fail closed).
      console.error(`order page: ${error.message}`);
    }
  }
  const baseTheme = readTheme(merchant.extra);
  const { palette, theme } = guestColors(brand, baseTheme);
  const name = brand?.name ?? merchant.name;

  return {
    tenant: {
      id: merchant.id,
      slug: merchant.slug,
      name,
      shortName: name,
      locationName: entry.storeName,
      currency: "IDR",
      theme,
      // A channel guests cannot pay on is not offered while another one can be ordered on (#201).
      serviceModes: modes.serviceModes,
      paymentChannels: shownPayment.channels,
      paymentLimits: shownPayment.limits,
      paymentBanks: shownPayment.banks,
      // Without a gateway account no online payment is offered; the guest pays at the counter (ADR-034).
      preview: !gateway,
      guestPayment,
      forms,
      // The same settings placement enforces. The modes a guest is exempt on come from one predicate,
      // `contactExempt`, as placement checks it: every mode at a table QR (ADR-018 amendment), and dine in
      // from a table QR at a counter dine-in store (#139).
      contact: { nameRequired: contact.name, phoneRequired: contact.phone, nameShown: contact.showName, phoneShown: contact.showPhone },
      contactExemptModes: modes.contactExemptModes,
      // "Nomor buzzer" (ADR-098): asked on the modes that are not exempt; placement judges the setting again.
      ...(buzzer.mode === "off" ? {} : { buzzer: { mode: buzzer.mode, max: buzzer.max } }),
      // The range even when the switch is off, so the status page of an older order checks a changed number against it.
      buzzerMax: buzzer.max,
      // Public by design: the client key and script identify the account but cannot move money.
      onlinePayment: gateway ? { provider: gateway.provider, clientKey: gateway.clientKey, scriptUrl: gateway.scriptUrl } : undefined,
      backUrl: layout.backUrl,
      brand: brand
        ? {
            tagline: brand.tagline,
            logoUrl: brand.logoUrl,
            markUrl: brand.markUrl,
            coverUrl: store?.cover_url ?? null,
            displayFont: brand.displayFont,
            salutation: brand.guestSalutation,
            instagram: brand.instagram,
            tiktok: brand.tiktok,
            whatsapp: brand.whatsapp,
            websiteUrl: brand.websiteUrl,
            mapsUrl: brand.mapsUrl,
            cssVars: { ...brandCssVars(palette), ...displayFontVar(brand.displayFont), ...brandThemeVars(brand) },
          }
        : undefined,
    },
    menu,
    menus,
    entry: {
      storeId: entry.storeId,
      storeCode: entry.storeCode,
      table: entry.table,
      canSwitchStore: entry.canSwitchStore,
      // Only a table QR knows which table is asking.
      tableService: entry.table ? tableServiceOptions(channelRows.find((row) => row.channel === "dine_in"), callStaffSwitch) : undefined,
      ...(entry.mode ? { modeName: entry.mode.name, modeId: entry.mode.id } : {}),
      ...(contact.maxQtyPerItem !== null ? { maxQtyPerItem: contact.maxQtyPerItem } : {}),
      ...(contact.itemNotes ? {} : { itemNotes: false }),
      ...(contact.whatsAppReceipt ? { whatsAppReceipt: true as const } : {}),
    },
    ordering,
    needsStoreChoice,
    landing: pickLanding({ request, viaPicker: false, landing: layout.landing }),
    look: { brand, baseTheme },
    staleChoice: entry.staleChoice === true,
    staleTable: entry.staleTable === true,
  };
}
