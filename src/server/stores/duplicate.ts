import "server-only";
import { createHash } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import { formatIdr } from "@/lib/ordering/cart";
import type { DB } from "@/server/db/types";
import type { Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { PaymentConfigError, checkStoreMethodsCoverage } from "@/server/payments/methods";
import { FIELD_BY_KEY, crossCheck, mergeSettings, type SettingKey, type SettingValue } from "@/server/settings/fields";
import { accessibleStoreIds } from "./access";
import {
  StoreConfigError,
  checkChannel,
  getStoreChannels,
  getStoreClosures,
  getStoreHours,
  getStoreSettings,
  writeStoreSettings,
  type ChannelConfig,
  type Closure,
} from "./config";
import { DAY_NAMES, localClock, type HoursRange } from "./hours";

/**
 * "Salin dari toko lain" (#101): copies chosen groups of one store's setup onto another store of the
 * same merchant, as ESB's "Duplicate From Other Branch" does. Only setup is copied. What makes a store
 * that store (name, code, address, location, cover), its hardware (devices, printers and their print
 * routes, tables and QR), stock, integrations and their keys, queue counters, past closures and the
 * live pause stay where they are.
 */

export class StoreCopyError extends Error {}

type Db = Kysely<DB> | Transaction<DB>;

export const COPY_GROUPS = ["hours", "channels", "settings", "charges", "payments", "prices", "menu"] as const;
export type CopyGroup = (typeof COPY_GROUPS)[number];

export interface CopyGroupInfo {
  label: string;
  help: string;
  /** Every one is needed, the same permissions that edit this data one by one. */
  permissions: readonly string[];
  /** Changes what guests pay. */
  money: boolean;
  /** `settings_audit_log.table_name` of the copy. */
  table: string;
}

export const COPY_GROUP_INFO: Record<CopyGroup, CopyGroupInfo> = {
  hours: {
    label: "Jam buka & tanggal tutup",
    help: "Jam buka diganti. Tanggal tutup yang akan datang ditambahkan.",
    permissions: ["store.write"],
    money: false,
    table: "store_hours",
  },
  channels: {
    label: "Channel & cara bayar",
    help: "Makan di tempat dan bawa pulang: aktif atau tidak, cara memesan, waktu bayar, minimal pesanan.",
    permissions: ["store.write"],
    money: false,
    table: "store_channels",
  },
  settings: {
    label: "Pengaturan pesanan",
    help: "Pengaturan yang toko sumber atur sendiri. Jeda pesanan tidak ikut.",
    permissions: ["store.write"],
    money: false,
    table: "store_settings",
  },
  charges: {
    label: "Pajak, biaya & pembulatan",
    help: "Versi toko untuk pajak dan biaya layanan, dan pembulatan total.",
    permissions: ["charge.config"],
    money: true,
    table: "charge_rules",
  },
  payments: {
    label: "Metode bayar",
    help: "Metode bayar toko dan channel-nya. Akun payment gateway tetap milik merchant.",
    permissions: ["payment.config"],
    money: true,
    table: "store_payment_methods",
  },
  prices: {
    label: "Harga & ketersediaan menu",
    help: "Harga khusus toko untuk dish dan pilihan, dan dish yang ditandai tidak tersedia.",
    permissions: ["menu.price", "menu.availability"],
    money: true,
    table: "store_dish_prices",
  },
  menu: {
    label: "Jadwal & dish unggulan",
    help: "Jam tampil kategori dan dish, dan dish unggulan khusus toko.",
    permissions: ["menu.write"],
    money: false,
    table: "menu_schedules",
  },
};

/** What a copy leaves behind, as staff read it in the dialog. */
export const NEVER_COPIED =
  "Tidak ikut disalin: nama, kode, alamat dan lokasi toko, meja dan QR, perangkat dan printer, stok, koneksi POS dan payment gateway, nomor antrian, tanggal tutup yang sudah lewat, dan jeda pesanan.";

const PERMISSION_NAMES: Record<string, string> = {
  "store.write": "mengubah konfigurasi toko",
  "charge.config": "mengatur pajak dan biaya",
  "payment.config": "mengatur metode pembayaran",
  "menu.price": "mengubah harga",
  "menu.availability": "mengubah ketersediaan",
  "menu.write": "mengubah menu",
};

/** Why a staff member cannot copy a group, or null when they can. */
export function copyGroupBlocked(group: CopyGroup, can: Can): string | null {
  const missing = COPY_GROUP_INFO[group].permissions.filter((code) => !can(code));
  return missing.length ? `Butuh izin ${missing.map((code) => PERMISSION_NAMES[code] ?? code).join(" dan ")}.` : null;
}

/** Reads the submitted groups: known ones, each once, at least one. */
export function parseCopyGroups(values: readonly string[]): CopyGroup[] {
  if (!values.length) throw new StoreCopyError("Pilih minimal satu bagian yang disalin.");
  const groups: CopyGroup[] = [];
  for (const value of values) {
    if (!(COPY_GROUPS as readonly string[]).includes(value)) throw new StoreCopyError("Bagian yang disalin tidak dikenal.");
    if (!groups.includes(value as CopyGroup)) groups.push(value as CopyGroup);
  }
  // Always in the same order, so the preview, the audit and the result read alike.
  return COPY_GROUPS.filter((group) => groups.includes(group));
}

export interface CopyRequest {
  sourceStoreId: string;
  targetStoreId: string;
  groups: CopyGroup[];
}

export interface StoreRef {
  id: string;
  code: string;
  name: string;
}

/** Other stores of the merchant this staff member manages, to copy onto a store they manage; else none. */
export async function listCopySources(db: Kysely<DB>, actor: Actor, targetStoreId: string): Promise<StoreRef[]> {
  const allowed = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  const rows = (
    await db
      .selectFrom("stores")
      .select(["id", "code", "name"])
      .where("merchant_id", "=", actor.merchantId)
      .where("deleted_at", "is", null)
      .orderBy("name")
      .execute()
  ).filter((row) => !allowed || allowed.has(row.id));
  if (!rows.some((row) => row.id === targetStoreId)) return [];
  return rows.filter((row) => row.id !== targetStoreId);
}

// ---------------------------------------------------------------- groups

interface Context {
  actor: Actor;
  source: StoreRef;
  target: StoreRef;
  /** The target store's local date: closures before it are not copied. */
  today: string;
}

/**
 * One group: how a store's data reads, what the target holds after the copy, how it reads to staff,
 * and how it is written. `next` and `read` produce plain JSON, compared as text to tell a change.
 */
interface GroupOps<S> {
  read(db: Db, ctx: Context, storeId: string): Promise<S>;
  next(source: S, target: S): S;
  describe(state: S): string[];
  write(trx: Transaction<DB>, ctx: Context, state: S): Promise<void>;
}

interface Planned {
  group: CopyGroup;
  before: unknown;
  after: unknown;
  beforeText: string[];
  afterText: string[];
  changed: boolean;
  write(trx: Transaction<DB>): Promise<void>;
}

type Planner = (db: Db, ctx: Context) => Promise<Planned>;

function planner<S>(group: CopyGroup, ops: GroupOps<S>): Planner {
  return async (db, ctx) => {
    const source = await ops.read(db, ctx, ctx.source.id);
    const target = await ops.read(db, ctx, ctx.target.id);
    const next = ops.next(source, target);
    return {
      group,
      before: target,
      after: next,
      beforeText: ops.describe(target),
      afterText: ops.describe(next),
      changed: JSON.stringify(target) !== JSON.stringify(next),
      write: (trx) => ops.write(trx, ctx, next),
    };
  };
}

const CHANNEL_NAMES: Record<string, string> = { dine_in: "Makan di tempat", takeaway: "Bawa pulang" };
const TIMING_NAMES: Record<string, string> = {
  pay_per_order: "bayar tiap pesan",
  pay_at_counter: "bayar di kasir",
  open_bill: "open bill",
};
const channelList = (channels: readonly string[] | null) =>
  channels ? channels.map((c) => (CHANNEL_NAMES[c] ?? c).toLowerCase()).join(", ") : "semua channel";
const percent = (rate: string) => `${rate.replace(/\.?0+$/, "").replace(".", ",")}%`;
const rupiah = (value: string) => formatIdr(Number(value));

// Hours: replaced. Closures: the source's coming ones are added, the target's own stay.
interface HoursState {
  hours: HoursRange[];
  closures: Closure[];
}

const hours: GroupOps<HoursState> = {
  read: async (db, ctx, storeId) => ({ hours: await getStoreHours(db, storeId), closures: await getStoreClosures(db, storeId, ctx.today) }),
  next: (source, target) => {
    const byDate = new Map(source.closures.map((c) => [c.date, c]));
    for (const closure of target.closures) byDate.set(closure.date, closure);
    return { hours: source.hours, closures: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)) };
  },
  describe: (state) => {
    const lines: string[] = [];
    if (!state.hours.length) lines.push("Jam buka belum diatur (selalu buka)");
    else {
      const perDay = DAY_NAMES.map((_, index) => {
        const ranges = state.hours.filter((r) => r.day === index + 1).map((r) => `${r.open}–${r.close}`);
        return ranges.length ? ranges.join(", ") : "tutup";
      });
      // Consecutive days with the same hours share one line: "Senin–Jumat: 08:00–22:00".
      for (let start = 0; start < 7; ) {
        let end = start;
        while (end + 1 < 7 && perDay[end + 1] === perDay[start]) end++;
        const days = start === end ? DAY_NAMES[start] : `${DAY_NAMES[start]}–${DAY_NAMES[end]}`;
        lines.push(`${days}: ${perDay[start]}`);
        start = end + 1;
      }
    }
    lines.push(state.closures.length ? `${state.closures.length} tanggal tutup mendatang` : "Tidak ada tanggal tutup mendatang");
    return lines;
  },
  write: async (trx, ctx, state) => {
    const storeId = ctx.target.id;
    await trx.deleteFrom("store_hours").where("store_id", "=", storeId).where("channel", "is", null).execute();
    if (state.hours.length) {
      await trx
        .insertInto("store_hours")
        .values(state.hours.map((r) => ({ store_id: storeId, channel: null, day_of_week: r.day, open_time: r.open, close_time: r.close })))
        .execute();
    }
    if (state.closures.length) {
      await trx
        .insertInto("store_closures")
        .values(state.closures.map((c) => ({ store_id: storeId, closed_on: c.date as unknown as Date, reason: c.reason })))
        .onConflict((oc) => oc.columns(["store_id", "closed_on"]).doNothing())
        .execute();
    }
  },
};

const channels: GroupOps<ChannelConfig[]> = {
  read: (db, _ctx, storeId) => getStoreChannels(db, storeId),
  next: (source) => source,
  describe: (state) =>
    state.map((c) => {
      const name = CHANNEL_NAMES[c.channel];
      if (!c.isEnabled) return `${name}: nonaktif`;
      const parts = [c.dineInMode === "table_qr" ? "QR di meja" : c.dineInMode === "counter" ? "QR di kasir" : null, TIMING_NAMES[c.paymentTiming]];
      if (c.minOrderAmount > 0) parts.push(`minimal ${formatIdr(c.minOrderAmount)}`);
      return `${name}: ${parts.filter(Boolean).join(", ")}`;
    }),
  write: async (trx, ctx, state) => {
    for (const config of state) {
      checkChannel(config);
      const values = {
        is_enabled: config.isEnabled,
        payment_timing: config.paymentTiming,
        dine_in_mode: config.dineInMode,
        min_order_amount: config.minOrderAmount,
      };
      await trx
        .insertInto("store_channels")
        .values({ store_id: ctx.target.id, channel: config.channel, ...values })
        .onConflict((oc) => oc.columns(["store_id", "channel"]).doUpdateSet(values))
        .execute();
    }
  },
};

type Overrides = Partial<Record<SettingKey, SettingValue>>;

function settingText(key: SettingKey, value: SettingValue): string {
  const field = FIELD_BY_KEY.get(key)!;
  const kind = field.kind;
  let shown = String(value);
  if (kind.type === "bool") shown = value ? "ya" : "tidak";
  else if (kind.type === "enum") shown = kind.options.find((o) => o.value === value)?.label ?? shown;
  else if (kind.type === "int" && kind.unit) shown = `${value} ${kind.unit}`;
  return `${field.label}: ${shown}`;
}

const settings: GroupOps<Overrides> = {
  read: async (db, ctx, storeId) => (await getStoreSettings(db, ctx.actor.merchantId, storeId)).overrides,
  next: (source) => source,
  describe: (state) => {
    const entries = Object.entries(state) as [SettingKey, SettingValue][];
    return entries.length ? entries.map(([key, value]) => settingText(key, value)) : ["Mengikuti pengaturan semua toko"];
  },
  write: async (trx, ctx, state) => {
    const current = await getStoreSettings(trx, ctx.actor.merchantId, ctx.target.id);
    const problem = crossCheck(mergeSettings(current.merchant, state));
    if (problem) throw new StoreCopyError(problem);
    const columns: Record<string, SettingValue> = {};
    for (const field of FIELD_BY_KEY.values()) if (!field.merchantOnly) columns[field.key] = state[field.key] ?? null;
    await writeStoreSettings(trx, ctx.actor, ctx.target.id, columns, current.version);
  },
};

// Charges: the store's own versions of merchant rules, copied row for row; the rate stays numeric text
// and fixed amounts stay bigint text, so no amount passes through a float.
interface ChargesState {
  rules: {
    code: string;
    type: string;
    name: string;
    sequence: number;
    base: string;
    rate: string | null;
    fixed_amount: string | null;
    is_inclusive: boolean;
    channels: string[] | null;
    exempt_tax_category_ids: string[] | null;
    rounding: string;
    is_active: boolean;
  }[];
  totalRounding: string | null;
}

const ROUNDING_NAMES: Record<string, string> = {
  none: "tanpa pembulatan",
  nearest_100: "ke Rp100 terdekat",
  down_100: "ke bawah, kelipatan Rp100",
  up_100: "ke atas, kelipatan Rp100",
};

const chargeRules: GroupOps<ChargesState> = {
  read: async (db, ctx, storeId) => {
    const rules = await db
      .selectFrom("charge_rules")
      .select([
        "code",
        "type",
        "name",
        "sequence",
        "base",
        "rate",
        "fixed_amount",
        "is_inclusive",
        "channels",
        "exempt_tax_category_ids",
        "rounding",
        "is_active",
      ])
      .where("merchant_id", "=", ctx.actor.merchantId)
      .where("store_id", "=", storeId)
      .orderBy("code")
      .execute();
    const rounding = await db
      .selectFrom("merchant_rounding")
      .select("mode")
      .where("merchant_id", "=", ctx.actor.merchantId)
      .where("store_id", "=", storeId)
      .executeTakeFirst();
    return {
      rules: rules.map((r) => ({ ...r, rate: r.rate === null ? null : String(r.rate), fixed_amount: r.fixed_amount === null ? null : String(r.fixed_amount) })),
      totalRounding: rounding?.mode ?? null,
    };
  },
  next: (source) => source,
  describe: (state) => {
    const lines = state.rules.map((r) => {
      if (!r.is_active) return `${r.name}: tidak berlaku di toko ini`;
      const amount = r.rate !== null ? percent(r.rate) : rupiah(r.fixed_amount ?? "0");
      return `${r.name}: ${amount}${r.is_inclusive ? " (termasuk harga)" : ""}, ${channelList(r.channels)}`;
    });
    if (!lines.length) lines.push("Pajak dan biaya mengikuti semua toko");
    lines.push(state.totalRounding ? `Pembulatan total: ${ROUNDING_NAMES[state.totalRounding] ?? state.totalRounding}` : "Pembulatan total mengikuti semua toko");
    return lines;
  },
  write: async (trx, ctx, state) => {
    const { merchantId } = ctx.actor;
    const storeId = ctx.target.id;
    await trx.deleteFrom("charge_rules").where("merchant_id", "=", merchantId).where("store_id", "=", storeId).execute();
    if (state.rules.length) {
      await trx
        .insertInto("charge_rules")
        .values(state.rules.map((r) => ({ ...r, merchant_id: merchantId, store_id: storeId })))
        .execute();
    }
    await trx.deleteFrom("merchant_rounding").where("merchant_id", "=", merchantId).where("store_id", "=", storeId).execute();
    if (state.totalRounding) {
      await trx.insertInto("merchant_rounding").values({ merchant_id: merchantId, store_id: storeId, mode: state.totalRounding }).execute();
    }
  },
};

// Payment methods: the store's own list; empty means it follows the merchant's. Rows point at the
// merchant's methods, which both stores share, so fees and the gateway account are never copied.
type PaymentsState = {
  merchant_payment_method_id: string;
  code: string;
  name: string;
  is_enabled: boolean;
  channels: string[] | null;
  sources: string[] | null;
  min_amount: string | null;
  max_amount: string | null;
  sort_order: number;
}[];

const storePayments: GroupOps<PaymentsState> = {
  read: async (db, ctx, storeId) => {
    const rows = await db
      .selectFrom("store_payment_methods as sp")
      .innerJoin("merchant_payment_methods as m", "m.id", "sp.merchant_payment_method_id")
      .innerJoin("payment_methods as p", "p.code", "m.payment_method_code")
      .select([
        "sp.merchant_payment_method_id",
        "m.payment_method_code as code",
        "p.display_name as name",
        "sp.is_enabled",
        "sp.channels",
        "sp.sources",
        "sp.min_amount",
        "sp.max_amount",
        "sp.sort_order",
      ])
      .where("m.merchant_id", "=", ctx.actor.merchantId)
      .where("sp.store_id", "=", storeId)
      .orderBy("sp.sort_order")
      .orderBy("m.payment_method_code")
      .execute();
    return rows.map((r) => ({
      ...r,
      min_amount: r.min_amount === null ? null : String(r.min_amount),
      max_amount: r.max_amount === null ? null : String(r.max_amount),
    }));
  },
  next: (source) => source,
  describe: (state) =>
    state.length
      ? state.map((m) => {
          if (!m.is_enabled) return `${m.name}: nonaktif`;
          const parts = [channelList(m.channels)];
          if (m.min_amount !== null) parts.push(`min ${rupiah(m.min_amount)}`);
          if (m.max_amount !== null) parts.push(`maks ${rupiah(m.max_amount)}`);
          return `${m.name}: ${parts.join(", ")}`;
        })
      : ["Mengikuti metode bayar semua toko"],
  write: async (trx, ctx, state) => {
    await trx.deleteFrom("store_payment_methods").where("store_id", "=", ctx.target.id).execute();
    if (state.length) {
      await trx
        .insertInto("store_payment_methods")
        .values(
          state.map((m) => ({
            store_id: ctx.target.id,
            merchant_payment_method_id: m.merchant_payment_method_id,
            is_enabled: m.is_enabled,
            channels: m.channels,
            sources: m.sources,
            min_amount: m.min_amount,
            max_amount: m.max_amount,
            sort_order: m.sort_order,
          })),
        )
        .execute();
    }
  },
};

interface PricesState {
  dishes: { dish_id: string; channel: string; price: string | null; is_available: boolean }[];
  options: { option_id: string; channel: string | null; price_delta: string }[];
}

const prices: GroupOps<PricesState> = {
  read: async (db, ctx, storeId) => {
    const dishes = await db
      .selectFrom("store_dish_prices as sp")
      .innerJoin("dishes as d", "d.id", "sp.dish_id")
      .select(["sp.dish_id", "sp.channel", "sp.price", "sp.is_available"])
      .where("d.merchant_id", "=", ctx.actor.merchantId)
      .where("sp.store_id", "=", storeId)
      .orderBy("sp.dish_id")
      .orderBy("sp.channel")
      .execute();
    const options = await db
      .selectFrom("option_price_overrides as o")
      .innerJoin("customization_options as co", "co.id", "o.option_id")
      .select(["o.option_id", "o.channel", "o.price_delta"])
      .where("co.merchant_id", "=", ctx.actor.merchantId)
      .where("o.store_id", "=", storeId)
      .orderBy("o.option_id")
      .orderBy("o.channel")
      .execute();
    return {
      dishes: dishes.map((d) => ({ ...d, price: d.price === null ? null : String(d.price) })),
      options: options.map((o) => ({ ...o, price_delta: String(o.price_delta) })),
    };
  },
  next: (source) => source,
  describe: (state) => {
    const priced = state.dishes.filter((d) => d.price !== null).length;
    const unavailable = state.dishes.filter((d) => !d.is_available).length;
    if (!priced && !unavailable && !state.options.length) return ["Harga dasar, semua dish tersedia"];
    return [
      `${priced} harga dish khusus toko`,
      `${unavailable} dish tidak tersedia`,
      `${state.options.length} harga pilihan khusus toko`,
    ];
  },
  write: async (trx, ctx, state) => {
    const storeId = ctx.target.id;
    // Every row of the target store is this merchant's: the store was checked to be the merchant's.
    await trx.deleteFrom("store_dish_prices").where("store_id", "=", storeId).execute();
    await trx.deleteFrom("option_price_overrides").where("store_id", "=", storeId).execute();
    if (state.dishes.length) {
      await trx.insertInto("store_dish_prices").values(state.dishes.map((d) => ({ ...d, store_id: storeId }))).execute();
    }
    if (state.options.length) {
      await trx.insertInto("option_price_overrides").values(state.options.map((o) => ({ ...o, store_id: storeId }))).execute();
    }
  },
};

interface MenuState {
  schedules: { category_id: string | null; dish_id: string | null; day_of_week: number; start_time: string; end_time: string; always_on: boolean }[];
  featured: string[];
}

const menuDisplay: GroupOps<MenuState> = {
  read: async (db, ctx, storeId) => {
    const schedules = await db
      .selectFrom("menu_schedules as ms")
      .leftJoin("categories as c", "c.id", "ms.category_id")
      .leftJoin("dishes as d", "d.id", "ms.dish_id")
      .select(["ms.category_id", "ms.dish_id", "ms.day_of_week", "ms.start_time", "ms.end_time", "ms.always_on"])
      .where((eb) => eb.or([eb("c.merchant_id", "=", ctx.actor.merchantId), eb("d.merchant_id", "=", ctx.actor.merchantId)]))
      .where("ms.store_id", "=", storeId)
      .orderBy("ms.category_id")
      .orderBy("ms.dish_id")
      .orderBy("ms.day_of_week")
      .orderBy("ms.start_time")
      .execute();
    const featured = await db
      .selectFrom("featured_dishes")
      .select("dish_id")
      .where("merchant_id", "=", ctx.actor.merchantId)
      .where("store_id", "=", storeId)
      .orderBy("sort_order")
      .execute();
    return { schedules, featured: featured.map((f) => f.dish_id) };
  },
  next: (source) => source,
  describe: (state) => {
    const targets = new Set(state.schedules.map((s) => s.category_id ?? s.dish_id)).size;
    return [
      targets ? `Jadwal sendiri untuk ${targets} kategori atau dish` : "Jadwal menu mengikuti semua toko",
      state.featured.length ? `${state.featured.length} dish unggulan khusus toko` : "Dish unggulan mengikuti semua toko",
    ];
  },
  write: async (trx, ctx, state) => {
    const storeId = ctx.target.id;
    await trx.deleteFrom("menu_schedules").where("store_id", "=", storeId).execute();
    await trx.deleteFrom("featured_dishes").where("merchant_id", "=", ctx.actor.merchantId).where("store_id", "=", storeId).execute();
    if (state.schedules.length) {
      await trx.insertInto("menu_schedules").values(state.schedules.map((s) => ({ ...s, store_id: storeId }))).execute();
    }
    if (state.featured.length) {
      await trx
        .insertInto("featured_dishes")
        .values(state.featured.map((dishId, index) => ({ merchant_id: ctx.actor.merchantId, store_id: storeId, dish_id: dishId, sort_order: index })))
        .execute();
    }
  },
};

const PLANNERS: Record<CopyGroup, Planner> = {
  hours: planner("hours", hours),
  channels: planner("channels", channels),
  settings: planner("settings", settings),
  charges: planner("charges", chargeRules),
  payments: planner("payments", storePayments),
  prices: planner("prices", prices),
  menu: planner("menu", menuDisplay),
};

// ---------------------------------------------------------------- preview and copy

export type Can = (permission: string) => boolean;

/**
 * Checks the request and loads both stores of the actor's merchant. With `lock`, both rows are locked
 * in id order, so two copies in opposite directions wait for each other instead of deadlocking.
 */
async function prepare(db: Db, actor: Actor, can: Can, request: CopyRequest, now: Date, lock: boolean): Promise<Context> {
  const { sourceStoreId, targetStoreId, groups } = request;
  if (!isUuid(targetStoreId)) throw new StoreCopyError("Toko tidak ditemukan.");
  if (!isUuid(sourceStoreId)) throw new StoreCopyError("Toko sumber tidak ditemukan.");
  if (sourceStoreId === targetStoreId) throw new StoreCopyError("Pilih toko lain sebagai sumber.");
  for (const group of parseCopyGroups(groups)) {
    const info = COPY_GROUP_INFO[group];
    if (!info.permissions.every(can)) throw new StoreCopyError(`Akun Anda tidak punya izin menyalin ${info.label}.`);
  }
  let query = db
    .selectFrom("stores")
    .select(["id", "code", "name", "timezone"])
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "in", [sourceStoreId, targetStoreId])
    .where("deleted_at", "is", null)
    .orderBy("id");
  if (lock) query = query.forUpdate();
  const rows = await query.execute();
  const allowed = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  const find = (id: string) => rows.find((row) => row.id === id && (!allowed || allowed.has(id)));
  const target = find(targetStoreId);
  if (!target) throw new StoreCopyError("Toko tidak ditemukan.");
  const source = find(sourceStoreId);
  if (!source) throw new StoreCopyError("Toko sumber tidak ditemukan.");
  const strip = (row: typeof target): StoreRef => ({ id: row.id, code: row.code, name: row.name });
  return { actor, source: strip(source), target: strip(target), today: localClock(now, target.timezone).date };
}

async function planAll(db: Db, ctx: Context, groups: readonly CopyGroup[]): Promise<Planned[]> {
  const planned: Planned[] = [];
  for (const group of parseCopyGroups(groups)) planned.push(await PLANNERS[group](db, ctx));
  return planned;
}

/** Ties a copy to the preview staff confirmed: the same groups, and the same data on both sides. */
function fingerprint(planned: readonly Planned[]): string {
  return createHash("sha256")
    .update(JSON.stringify(planned.map((p) => [p.group, p.before, p.after])))
    .digest("hex");
}

export interface GroupPreview {
  group: CopyGroup;
  label: string;
  money: boolean;
  changed: boolean;
  before: string[];
  after: string[];
}

export interface CopyPreview {
  source: StoreRef;
  target: StoreRef;
  groups: GroupPreview[];
  fingerprint: string;
}

/** What a copy would change at the target store, per group. Writes nothing. */
export async function previewStoreCopy(db: Kysely<DB>, actor: Actor, can: Can, request: CopyRequest, now: Date = new Date()): Promise<CopyPreview> {
  const ctx = await prepare(db, actor, can, request, now, false);
  const planned = await planAll(db, ctx, request.groups);
  return {
    source: ctx.source,
    target: ctx.target,
    groups: planned.map((p) => ({
      group: p.group,
      label: COPY_GROUP_INFO[p.group].label,
      money: COPY_GROUP_INFO[p.group].money,
      changed: p.changed,
      before: p.beforeText,
      after: p.afterText,
    })),
    fingerprint: fingerprint(planned),
  };
}

/**
 * Copies the chosen groups in one transaction. Groups already equal are skipped, so running the same
 * copy again writes nothing. A `fingerprint` from the preview refuses a copy when either store changed
 * since. Each changed group gets one audit row on the target store.
 */
export async function copyStoreConfig(
  db: Kysely<DB>,
  actor: Actor,
  can: Can,
  request: CopyRequest & { fingerprint?: string },
  now: Date = new Date(),
): Promise<{ changed: CopyGroup[] }> {
  return db.transaction().execute(async (trx) => {
    const ctx = await prepare(trx, actor, can, request, now, true);
    const planned = await planAll(trx, ctx, request.groups);
    if (request.fingerprint && request.fingerprint !== fingerprint(planned)) {
      throw new StoreCopyError("Data toko berubah sejak pratinjau. Lihat perubahan lagi sebelum menyalin.");
    }
    const changed = planned.filter((p) => p.changed);
    try {
      for (const p of changed) {
        await p.write(trx);
        await trx
          .insertInto("settings_audit_log")
          .values({
            merchant_id: actor.merchantId,
            store_id: ctx.target.id,
            table_name: COPY_GROUP_INFO[p.group].table,
            record_id: ctx.target.id,
            changed_by: actor.membershipId,
            changed_via: "web_admin",
            old_value: JSON.stringify(p.before),
            new_value: JSON.stringify({ copiedFrom: ctx.source.id, value: p.after }),
          })
          .execute();
      }
      // A copied channel or method list must still leave every paid-first channel an online method.
      if (changed.some((p) => p.group === "channels" || p.group === "payments")) {
        await checkStoreMethodsCoverage(trx, actor.merchantId, ctx.target);
      }
    } catch (error) {
      if (error instanceof PaymentConfigError || error instanceof StoreConfigError) throw new StoreCopyError(error.message);
      throw error;
    }
    return { changed: changed.map((p) => p.group) };
  });
}
