import "server-only";
import { createHash } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import { formatIdr } from "@/lib/ordering/cart";
import { canonicalRate, sqlConflictTarget } from "@/server/charges/rules";
import type { DB } from "@/server/db/types";
import type { Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { PaymentConfigError, checkStoreMethodsCoverage } from "@/server/payments/methods";
import { whatsAppReceiptsAvailable } from "@/server/receipts/links";
import { FIELD_BY_KEY, crossCheck, lockedSettingKeys, lockedSettingNote, mergeSettings, type SettingKey, type SettingValue, type SettingValues } from "@/server/settings/fields";
import { accessibleStoreIds } from "./access";
import {
  StoreConfigError,
  checkChannel,
  getStoreChannels,
  getMerchantSettings,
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
}

export const COPY_GROUP_INFO: Record<CopyGroup, CopyGroupInfo> = {
  hours: {
    label: "Jam buka dan tanggal tutup",
    help: "Jam buka diganti. Tanggal tutup yang akan datang ditambahkan.",
    permissions: ["store.write"],
    money: false,
  },
  channels: {
    label: "Cara pesan dan waktu bayar",
    help: "Makan di tempat dan bawa pulang: aktif atau tidak, QR di meja atau di kasir, kapan tamu membayar, minimal pesanan.",
    permissions: ["store.write"],
    money: false,
  },
  settings: {
    label: "Pengaturan pesanan",
    help: "Diganti dengan pengaturan yang cabang sumber atur sendiri. Yang hanya diatur cabang tujuan kembali ikut semua cabang. Jeda pesanan tidak ikut.",
    permissions: ["store.write"],
    money: false,
  },
  charges: {
    label: "Pajak, biaya, pembulatan",
    help: "Diganti dengan versi cabang sumber untuk pajak, biaya layanan dan pembulatan total. Versi milik cabang tujuan yang tidak ada di sumber dihapus; yang sudah dipakai pesanan tetap tersimpan, tetapi dibuat menagih sama seperti sumber.",
    permissions: ["charge.config"],
    money: true,
  },
  payments: {
    label: "Metode bayar",
    help: "Diganti dengan daftar metode bayar cabang sumber. Metode yang hanya ada di cabang tujuan dihapus. Akun pembayaran tetap milik usaha.",
    permissions: ["payment.config"],
    money: true,
  },
  prices: {
    label: "Harga dan item yang dijual",
    help: "Harga khusus dan item yang tidak dijual mengikuti cabang sumber. Status Habis tidak ikut disalin: Habis di cabang tujuan tetap, dan item yang baru dijual di cabang tujuan mulai Tersedia. Harga khusus cabang tujuan dipertahankan atau ditimpa sesuai pilihan di bawah.",
    // Which items the branch sells is a menu change (PM, #421), so menu.write too.
    permissions: ["menu.price", "menu.availability", "menu.write"],
    money: true,
  },
  menu: {
    label: "Menu unggulan dan jadwal",
    help: "Diganti dengan jadwal tampil dan menu unggulan cabang sumber. Jadwal yang hanya ada di cabang tujuan dihapus.",
    permissions: ["menu.write"],
    money: false,
  },
};

/** What a copy leaves behind, as staff read it in the dialog. */
export const NEVER_COPIED =
  "Meja, QR, kasir, printer, stok, dan akun pembayaran tidak ikut disalin. Begitu juga nama, kode, alamat, koneksi POS, nomor antrian, tanggal tutup yang sudah lewat, dan jeda pesanan.";

/**
 * The persona tests (r1, Sari) asked whether the menu itself had been copied. Not shown yet: the Salin
 * page of PR 4 (#214) renders it (plan 2026-10-17-160-cabang).
 */
export const MENU_SHARED = "Menu (item, kategori, pilihan tamu) sudah dipakai bersama semua cabang, jadi tidak perlu disalin.";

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
  /** Keep the target's own dish and option prices; the default of "Salin ke cabang" (ADR-059). */
  keepTargetPrices?: boolean;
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
  /** The merchant's settings, which a store without its own value follows. */
  merchantSettings: SettingValues;
  /** The target keeps its own dish and option prices (the default of "Salin ke cabang", ADR-059). */
  keepTargetPrices: boolean;
  /** Settings the actor may not change (`lockedSettingKeys`): a copy leaves the target's as they are (#374). */
  locked: readonly SettingKey[];
}

/**
 * One line of a group as staff read it. `fallback` is what the store has when this row is absent (the
 * merchant's value, the base price), so a row only one store has still reads as "before → after".
 */
interface Row {
  key: string;
  label: string;
  value: string;
  fallback: string;
  /** What the after side says when the copy removes this row, when "fallback (dihapus …)" would mislead. */
  removed?: string;
}

/**
 * One group: how a store's data reads, what the target holds after the copy, how it reads to staff,
 * and how it is written. `read` and `next` produce plain JSON, compared as text to tell a change, and
 * `rows` must show every field of it, so a change is never invisible in the preview.
 */
interface GroupOps<S> {
  read(db: Db, ctx: Context, store: StoreRef): Promise<S>;
  next(source: S, target: S, ctx: Context): S;
  /** Lines naming what the target keeps although the source differs, such as its own prices. */
  kept?(source: S, target: S, ctx: Context): string[];
  rows(state: S, ctx: Context): Row[];
  /** The rows a store holds, by table and row key, as the audit log records them. */
  records(state: S, ctx: Context): AuditRecord[];
  /** What a store with no rows has. */
  empty: string;
  /** A rule the copied result breaks at the target, or null. */
  check?(state: S, ctx: Context): string | null;
  write(trx: Transaction<DB>, ctx: Context, state: S): Promise<void>;
  /** Puts a snapshot back on undo, when `write` alone would not (hours only add closures). */
  restore?(trx: Transaction<DB>, ctx: Context, state: S): Promise<void>;
}

interface AuditRecord {
  table: string;
  key: string;
  value: unknown;
}

interface AuditChange {
  table: string;
  key: string;
  before: unknown;
  after: unknown;
}

interface Planned {
  group: CopyGroup;
  before: unknown;
  after: unknown;
  beforeText: string[];
  afterText: string[];
  changed: boolean;
  problem: string | null;
  /** One entry per row the copy adds, changes or removes at the target. */
  audits: AuditChange[];
  kept: string[];
  write(trx: Transaction<DB>): Promise<void>;
}

/** The rows that differ between two snapshots of a store, by table and key. */
function changedRecords(before: readonly AuditRecord[], after: readonly AuditRecord[]): AuditChange[] {
  const id = (r: AuditRecord) => `${r.table}\u0000${r.key}`;
  const was = new Map(before.map((r) => [id(r), r]));
  const will = new Map(after.map((r) => [id(r), r]));
  const changes: AuditChange[] = [];
  for (const key of new Set([...will.keys(), ...was.keys()])) {
    const old = was.get(key);
    const next = will.get(key);
    if (JSON.stringify(old?.value) === JSON.stringify(next?.value)) continue;
    const { table, key: rowKey } = (next ?? old)!;
    changes.push({ table, key: rowKey, before: old?.value ?? null, after: next?.value ?? null });
  }
  return changes;
}

type Planner = (db: Db, ctx: Context) => Promise<Planned>;

/** Unchanged groups list this many rows before "and N more". */
const SUMMARY_ROWS = 8;

/**
 * Before and after of a changed group: every row that differs, side by side, including rows the copy
 * removes from the target, then how many rows stay the same. Never a bare count of what changes.
 */
export function diffRows(before: readonly Row[], after: readonly Row[]): { before: string[]; after: string[] } {
  const was = new Map(before.map((row) => [row.key, row]));
  const will = new Map(after.map((row) => [row.key, row]));
  const keys = [...new Set([...after.map((row) => row.key), ...before.map((row) => row.key)])];
  const result = { before: [] as string[], after: [] as string[] };
  let same = 0;
  for (const key of keys) {
    const old = was.get(key);
    const next = will.get(key);
    if (old && next && old.value === next.value) {
      same++;
      continue;
    }
    const label = (next ?? old)!.label;
    result.before.push(`${label}: ${old ? old.value : next!.fallback}`);
    result.after.push(`${label}: ${next ? next.value : (old!.removed ?? `${old!.fallback} (aturan khusus cabang ini dihapus)`)}`);
  }
  if (same) {
    result.before.push(`${same} lainnya tetap sama`);
    result.after.push(`${same} lainnya tetap sama`);
  }
  return result;
}

function summary(rows: readonly Row[], empty: string): string[] {
  if (!rows.length) return [empty];
  const lines = rows.slice(0, SUMMARY_ROWS).map((row) => `${row.label}: ${row.value}`);
  if (rows.length > SUMMARY_ROWS) lines.push(`dan ${rows.length - SUMMARY_ROWS} lainnya`);
  return lines;
}

function planner<S>(group: CopyGroup, ops: GroupOps<S>): Planner {
  return async (db, ctx) => {
    const source = await ops.read(db, ctx, ctx.source);
    const target = await ops.read(db, ctx, ctx.target);
    const next = ops.next(source, target, ctx);
    // A group changes exactly when a row it writes differs, the same comparison the audit log uses, so
    // display-only fields (dish, category or method names) never mark a group changed without a row.
    const audits = changedRecords(ops.records(target, ctx), ops.records(next, ctx));
    const changed = audits.length > 0;
    const beforeRows = ops.rows(target, ctx);
    const afterRows = ops.rows(next, ctx);
    const text = changed
      ? diffRows(beforeRows, afterRows)
      : { before: summary(beforeRows, ops.empty), after: summary(afterRows, ops.empty) };
    if (changed && !text.before.length) {
      // Only an empty side: say so instead of showing two empty columns.
      text.before.push(ops.empty);
      text.after.push(ops.empty);
    }
    return {
      group,
      before: target,
      after: next,
      beforeText: text.before.length ? text.before : [ops.empty],
      afterText: text.after.length ? text.after : [ops.empty],
      changed,
      problem: changed && ops.check ? ops.check(next, ctx) : null,
      audits,
      kept: ops.kept ? ops.kept(source, target, ctx) : [],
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
const channelName = (channel: string) => (CHANNEL_NAMES[channel] ?? channel).toLowerCase();
const channelList = (channels: readonly string[] | null) => (channels ? channels.map(channelName).join(", ") : "semua cara pesan");
/** A rate as the charges page writes it: "7,5%", "10%", "100%". */
export const percentText = (rate: string) => `${canonicalRate(rate).replace(".", ",")}%`;
const rupiah = (value: string | number) => formatIdr(Number(value));
const signedRupiah = (value: string) => (Number(value) < 0 ? rupiah(value) : `+${rupiah(value)}`);
const rangesText = (ranges: readonly { day: number; open: string; close: string }[]) =>
  ranges.map((r) => `${DAY_NAMES[r.day - 1]} ${r.open}–${r.close}`).join(", ");

/** Refuses a store whose rows point at another merchant's menu or payment methods, instead of silently skipping them. */
function refuseForeign(count: number, what: string, store: StoreRef) {
  if (count > 0) {
    throw new StoreCopyError(`${what} ${store.name} berisi ${count} baris yang tidak menunjuk ke data merchant ini. Hubungi admin Servana sebelum menyalin.`);
  }
}

// Hours: replaced. Closures: the source's coming ones are added, the target's own stay.
interface HoursState {
  hours: HoursRange[];
  closures: Closure[];
}

const hours: GroupOps<HoursState> = {
  read: async (db, ctx, store) => ({ hours: await getStoreHours(db, store.id), closures: await getStoreClosures(db, store.id, ctx.today) }),
  next: (source, target) => {
    const byDate = new Map(source.closures.map((c) => [c.date, c]));
    for (const closure of target.closures) byDate.set(closure.date, closure);
    return { hours: source.hours, closures: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)) };
  },
  rows: (state) => [
    ...(state.hours.length
      ? DAY_NAMES.map((day, index) => {
          const ranges = state.hours.filter((r) => r.day === index + 1).map((r) => `${r.open}–${r.close}`);
          return { key: `day:${index + 1}`, label: day, value: ranges.length ? ranges.join(", ") : "tutup", fallback: "selalu buka (jam belum diatur)" };
        })
      : []),
    ...state.closures.map((c) => ({ key: `closure:${c.date}`, label: `Tutup ${c.date}`, value: c.reason ?? "tanpa alasan", fallback: "buka" })),
  ],
  empty: "Jam buka belum diatur (selalu buka), tidak ada tanggal tutup mendatang",
  records: (state, ctx) => [
    { table: "store_hours", key: ctx.target.id, value: state.hours },
    ...state.closures.map((c) => ({ table: "store_closures", key: c.date, value: { reason: c.reason, guest_message: c.guestMessage } })),
  ],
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
        .values(state.closures.map((c) => ({ store_id: storeId, closed_on: c.date as unknown as Date, reason: c.reason, guest_message: c.guestMessage })))
        .onConflict((oc) => oc.columns(["store_id", "closed_on"]).doNothing())
        .execute();
    }
  },
  // The copy only adds closures; an undo also removes the coming ones the snapshot did not have.
  restore: async (trx, ctx, state) => {
    let removed = trx.deleteFrom("store_closures").where("store_id", "=", ctx.target.id).where("closed_on", ">=", ctx.today as unknown as Date);
    if (state.closures.length) removed = removed.where("closed_on", "not in", state.closures.map((c) => c.date as unknown as Date));
    await removed.execute();
    await hours.write(trx, ctx, state);
  },
};

const channels: GroupOps<ChannelConfig[]> = {
  read: (db, _ctx, store) => getStoreChannels(db, store.id),
  next: (source) => source,
  rows: (state) =>
    state.map((c) => {
      const parts = [
        c.isEnabled ? "aktif" : "nonaktif",
        c.isEnabled && c.guestOrdering === false ? "hanya di kasir" : null,
        c.dineInMode === "table_qr" ? "QR di meja" : c.dineInMode === "counter" ? "QR di kasir" : null,
        TIMING_NAMES[c.paymentTiming],
        c.minOrderAmount > 0 ? `minimal ${formatIdr(c.minOrderAmount)}` : "tanpa minimal",
        c.callWaiter ? "panggil pelayan" : null,
        c.requestBill ? "minta bill" : null,
      ];
      return { key: c.channel, label: CHANNEL_NAMES[c.channel], value: parts.filter(Boolean).join(", "), fallback: "nonaktif" };
    }),
  empty: "Tidak ada cara pesan",
  records: (state) => state.map((c) => ({ table: "store_channels", key: c.channel, value: c })),
  write: async (trx, ctx, state) => {
    for (const config of state) {
      checkChannel(config);
      const values = {
        is_enabled: config.isEnabled,
        // A record from before 0072 has no value: guests ordered then, as the column's default says.
        guest_ordering: config.guestOrdering ?? true,
        payment_timing: config.paymentTiming,
        dine_in_mode: config.dineInMode,
        min_order_amount: config.minOrderAmount,
        call_waiter_enabled: config.callWaiter,
        request_bill_enabled: config.requestBill,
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

function settingValueText(key: SettingKey, value: SettingValue): string {
  const kind = FIELD_BY_KEY.get(key)!.kind;
  if (value === null) return "kosong";
  if (kind.type === "bool") return value ? "ya" : "tidak";
  if (kind.type === "enum") return kind.options.find((o) => o.value === value)?.label ?? String(value);
  if (kind.type === "int" && kind.unit) return `${value} ${kind.unit}`;
  return String(value);
}

/** `next` with the target's own value of every locked setting put back, or none if it had none. */
function keepLocked(next: Overrides, target: Overrides, locked: readonly SettingKey[]): Overrides {
  const out = { ...next };
  for (const key of locked) {
    if (key in target) out[key] = target[key];
    else delete out[key];
  }
  return out;
}

// Settings: the target's own values are replaced by the source's. One the target set and the source
// did not goes back to the merchant's value; the preview names it. A setting the actor may not change
// (the manual-discount limit without order.discount, #374) stays as the target has it, and the preview
// says so: copying would otherwise change it past the lock the settings form enforces.
const settings: GroupOps<Overrides> = {
  read: async (db, ctx, store) => (await getStoreSettings(db, ctx.actor.merchantId, store.id)).overrides,
  next: (source, target, ctx) => keepLocked(source, target, ctx.locked),
  kept: (source, target, ctx) =>
    ctx.locked
      .filter((key) => (source[key] ?? null) !== (target[key] ?? null))
      .map((key) => {
        const field = FIELD_BY_KEY.get(key)!;
        const value = key in target ? settingValueText(key, target[key] ?? null) : `ikut semua toko (${settingValueText(key, ctx.merchantSettings[key])})`;
        return `${field.label} tetap ${value}. ${lockedSettingNote(field)}`;
      }),
  rows: (state, ctx) =>
    (Object.entries(state) as [SettingKey, SettingValue][])
      // A setting Studio does not show yet (#368) is copied as it is but not listed.
      .filter(([key]) => !FIELD_BY_KEY.get(key)!.hidden)
      .map(([key, value]) => ({
        key,
        label: FIELD_BY_KEY.get(key)!.label,
        value: settingValueText(key, value),
        fallback: `ikut semua toko (${settingValueText(key, ctx.merchantSettings[key])})`,
      })),
  empty: "Mengikuti pengaturan semua toko",
  records: (state, ctx) => [{ table: "store_settings", key: ctx.target.id, value: state }],
  check: (state, ctx) => crossCheck(mergeSettings(ctx.merchantSettings, state)),
  write: async (trx, ctx, planned) => {
    const current = await getStoreSettings(trx, ctx.actor.merchantId, ctx.target.id);
    // Read again under the lock: whatever the plan held, the target's locked values are what it has now.
    const state = keepLocked(planned, current.overrides, ctx.locked);
    const problem = crossCheck(mergeSettings(current.merchant, state));
    if (problem) throw new StoreCopyError(problem);
    const columns: Record<string, SettingValue> = {};
    for (const field of FIELD_BY_KEY.values()) if (!field.merchantOnly) columns[field.key] = state[field.key] ?? null;
    await writeStoreSettings(trx, ctx.actor, ctx.target.id, columns, current.version);
  },
};

// Charges: the store's own versions of merchant rules, copied row for row; the rate stays numeric text
// and fixed amounts stay bigint text, so no amount passes through a float.
interface ChargeRow {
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
}

type ChargeRule = ChargeRow & { exemptNames: string[] };

interface ChargesState {
  /** The store's own rules, by code. */
  rules: ChargeRule[];
  totalRounding: string | null;
  /** Codes of the store's own rules that past orders point at (`order_charges`): changed, never deleted. */
  used: string[];
  /** The merchant's rules, which a store without its own rule of that code follows. */
  merchant: ChargeRule[];
}

const byCode = (a: { code: string }, b: { code: string }) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
const sameRule = (a: ChargeRule, b: ChargeRule) => JSON.stringify(a) === JSON.stringify(b);

const TOTAL_ROUNDING_NAMES: Record<string, string> = {
  none: "tanpa pembulatan",
  nearest_100: "ke Rp100 terdekat",
  down_100: "ke bawah, kelipatan Rp100",
  up_100: "ke atas, kelipatan Rp100",
};
// As the charges page names them.
const CHARGE_TYPE_NAMES: Record<string, string> = { tax: "pajak", service: "biaya layanan", packaging: "kemasan", delivery: "ongkir", custom: "lainnya" };
const RULE_ROUNDING_NAMES: Record<string, string> = { round: "pembulatan biasa", floor: "pembulatan ke bawah", ceil: "pembulatan ke atas" };
const BASE_NAMES: Record<string, string> = {
  subtotal: "dari subtotal",
  after_discount: "dari subtotal setelah diskon",
  running_total: "dari total berjalan",
};

function chargeText(rule: ChargesState["rules"][number]): string {
  const amount = rule.rate !== null ? percentText(rule.rate) : rupiah(rule.fixed_amount ?? "0");
  return [
    rule.is_active ? null : "tidak berlaku di toko ini",
    `${amount}${rule.is_inclusive ? " termasuk harga" : ""}`,
    BASE_NAMES[rule.base] ?? rule.base,
    channelList(rule.channels),
    RULE_ROUNDING_NAMES[rule.rounding] ?? rule.rounding,
    `urutan ${rule.sequence}`,
    rule.exemptNames.length ? `bebas untuk ${rule.exemptNames.join(", ")}` : null,
    `jenis ${CHARGE_TYPE_NAMES[rule.type] ?? rule.type}`,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * Charges: the target's own rules become the source's. A rule of a code the source has is updated in
 * place, keeping its id; a rule only the target has is deleted, so the target follows the merchant
 * again, unless a past order points at it (`order_charges.charge_rule_id`). That one is kept and made
 * to charge what the source charges: the merchant rule's values, or off when the merchant has none.
 */
const chargeRules: GroupOps<ChargesState> = {
  read: async (db, ctx, store) => {
    const rows = await db
      .selectFrom("charge_rules")
      .select([
        "store_id",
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
      // An archived rule (ADR-061) is only the anchor of old order lines: never copied, kept or deleted.
      .where("archived_at", "is", null)
      .where((eb) => eb.or([eb("store_id", "is", null), eb("store_id", "=", store.id)]))
      .execute();
    const categories = new Map(
      (await db.selectFrom("tax_categories").select(["id", "name"]).where("merchant_id", "=", ctx.actor.merchantId).execute()).map((c) => [c.id, c.name]),
    );
    const rounding = await db
      .selectFrom("merchant_rounding")
      .select("mode")
      .where("merchant_id", "=", ctx.actor.merchantId)
      .where("store_id", "=", store.id)
      .executeTakeFirst();
    const used = await db
      .selectFrom("charge_rules as cr")
      .select("cr.code")
      .where("cr.merchant_id", "=", ctx.actor.merchantId)
      .where("cr.store_id", "=", store.id)
      .where("cr.archived_at", "is", null)
      .where((eb) => eb.exists(eb.selectFrom("order_charges as oc").select("oc.id").whereRef("oc.charge_rule_id", "=", "cr.id")))
      .execute();
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- store_id only splits the two lists
    const rule = ({ store_id, ...r }: (typeof rows)[number]): ChargeRule => ({
      ...r,
      rate: r.rate === null ? null : String(r.rate),
      fixed_amount: r.fixed_amount === null ? null : String(r.fixed_amount),
      exemptNames: (r.exempt_tax_category_ids ?? []).map((id) => categories.get(id) ?? "kategori pajak terhapus"),
    });
    return {
      rules: rows.filter((r) => r.store_id === store.id).map(rule).sort(byCode),
      totalRounding: rounding?.mode ?? null,
      used: used.map((u) => u.code).sort(),
      merchant: rows.filter((r) => r.store_id === null).map(rule).sort(byCode),
    };
  },
  next: (source, target) => {
    const copied = new Set(source.rules.map((r) => r.code));
    const kept = target.rules
      .filter((r) => !copied.has(r.code) && target.used.includes(r.code))
      .map((r) => target.merchant.find((m) => m.code === r.code) ?? { ...r, is_active: false });
    return { rules: [...source.rules, ...kept].sort(byCode), totalRounding: source.totalRounding, used: target.used, merchant: target.merchant };
  },
  rows: (state) => [
    ...state.rules.map((r) => {
      const merchantRule = state.merchant.find((m) => m.code === r.code);
      // A rule kept only because an old order points at it says so, with what it now charges.
      const kept = state.used.includes(r.code) && (merchantRule ? sameRule(r, merchantRule) : !r.is_active);
      return {
        key: `rule:${r.code}`,
        label: `${r.name} (${r.code})`,
        value: `${chargeText(r)}${kept ? (merchantRule ? ", sama dengan semua toko" : "") + " (tetap tersimpan karena sudah dipakai pesanan)" : ""}`,
        fallback: "ikut aturan semua toko",
      };
    }),
    ...(state.totalRounding
      ? [{ key: "rounding", label: "Pembulatan total", value: TOTAL_ROUNDING_NAMES[state.totalRounding] ?? state.totalRounding, fallback: "ikut semua toko" }]
      : []),
  ],
  empty: "Pajak, biaya dan pembulatan total mengikuti semua toko",
  records: (state, ctx) => [
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- exemptNames is for the preview, not a column
    ...state.rules.map(({ exemptNames, ...r }) => ({ table: "charge_rules", key: r.code, value: r })),
    ...(state.totalRounding ? [{ table: "merchant_rounding", key: ctx.target.id, value: { mode: state.totalRounding } }] : []),
  ],
  write: async (trx, ctx, state) => {
    const { merchantId } = ctx.actor;
    const storeId = ctx.target.id;
    // Updated in place, so an old order's charge keeps pointing at the same row.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- exemptNames is for the preview, not a column
    for (const { exemptNames, code, ...columns } of state.rules) {
      await trx
        .insertInto("charge_rules")
        .values({ merchant_id: merchantId, store_id: storeId, code, ...columns })
        .onConflict((oc) => oc.expression(sqlConflictTarget).doUpdateSet(columns))
        .execute();
    }
    // Only rules no order points at are left to delete: `next` keeps the others.
    let removed = trx.deleteFrom("charge_rules").where("merchant_id", "=", merchantId).where("store_id", "=", storeId).where("archived_at", "is", null);
    if (state.rules.length) removed = removed.where("code", "not in", state.rules.map((r) => r.code));
    await removed.execute();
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
  read: async (db, ctx, store) => {
    const rows = await db
      .selectFrom("store_payment_methods as sp")
      // Left joins: every row of the store is read, and one the copy cannot name is refused below.
      .leftJoin("merchant_payment_methods as m", "m.id", "sp.merchant_payment_method_id")
      .leftJoin("payment_methods as p", "p.code", "m.payment_method_code")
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
        "m.merchant_id",
      ])
      .where("sp.store_id", "=", store.id)
      .orderBy("sp.sort_order")
      .orderBy("m.payment_method_code")
      .execute();
    // The copy replaces every row of the target, so a row it cannot show is refused, not skipped.
    const own = rows.flatMap(({ merchant_id, code, name, ...r }) =>
      merchant_id === ctx.actor.merchantId && code !== null && name !== null ? [{ ...r, code, name }] : [],
    );
    refuseForeign(rows.length - own.length, "Metode bayar toko", store);
    return own.map((r) => ({
      ...r,
      min_amount: r.min_amount === null ? null : String(r.min_amount),
      max_amount: r.max_amount === null ? null : String(r.max_amount),
    }));
  },
  next: (source) => source,
  rows: (state) =>
    state.map((m) => ({
      key: m.code,
      label: m.name,
      value: [
        m.is_enabled ? "aktif" : "nonaktif",
        channelList(m.channels),
        m.sources ? `hanya ${m.sources.join(", ")}` : null,
        m.min_amount !== null ? `min ${rupiah(m.min_amount)}` : null,
        m.max_amount !== null ? `maks ${rupiah(m.max_amount)}` : null,
        `urutan ${m.sort_order + 1}`,
      ]
        .filter(Boolean)
        .join(", "),
      fallback: "ikut daftar semua toko",
    })),
  empty: "Mengikuti metode bayar semua toko",
  records: (state) =>
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- code and name are for the preview, not columns
    state.map(({ code, name, ...m }) => ({ table: "store_payment_methods", key: m.merchant_payment_method_id, value: m })),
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
  dishes: { dish_id: string; channel: string; price: string | null; is_available: boolean; name: string; base_price: string }[];
  options: { option_id: string; channel: string | null; price_delta: string; name: string; base_delta: string }[];
  /** Items the store does not sell (#421). Absent from a snapshot saved before migration 0089. */
  notSold?: { dish_id: string; name: string }[];
}

const prices: GroupOps<PricesState> = {
  read: async (db, ctx, store) => {
    const merchantId = ctx.actor.merchantId;
    const dishes = await db
      .selectFrom("store_dish_prices as sp")
      .innerJoin("dishes as d", "d.id", "sp.dish_id")
      .select(["sp.dish_id", "sp.channel", "sp.price", "sp.is_available", "d.name", "d.base_price", "d.merchant_id"])
      .where("sp.store_id", "=", store.id)
      // A deleted item is not part of the menu: it is neither copied nor counted as a change (#572).
      .where("d.deleted_at", "is", null)
      .orderBy("d.name")
      .orderBy("sp.dish_id")
      .orderBy("sp.channel")
      .execute();
    const options = await db
      .selectFrom("option_price_overrides as o")
      .innerJoin("customization_options as co", "co.id", "o.option_id")
      .innerJoin("customization_groups as g", "g.id", "co.group_id")
      .innerJoin("dishes as parent", "parent.id", "g.parent_dish_id")
      .innerJoin("dishes as child", "child.id", "co.child_dish_id")
      .select(["o.option_id", "o.channel", "o.price_delta", "co.price_delta as base_delta", "co.merchant_id", "parent.name as parent", "child.name as child"])
      .where("o.store_id", "=", store.id)
      .where("parent.deleted_at", "is", null)
      .where("child.deleted_at", "is", null)
      .orderBy("parent.name")
      .orderBy("child.name")
      .orderBy("o.option_id")
      .orderBy("o.channel")
      .execute();
    const notSold = await db
      .selectFrom("store_dish_not_sold as ns")
      .innerJoin("dishes as d", "d.id", "ns.dish_id")
      .select(["ns.dish_id", "d.name", "d.merchant_id"])
      .where("ns.store_id", "=", store.id)
      .where("d.deleted_at", "is", null)
      .orderBy("d.name")
      .orderBy("ns.dish_id")
      .execute();
    refuseForeign(
      dishes.filter((d) => d.merchant_id !== merchantId).length +
        options.filter((o) => o.merchant_id !== merchantId).length +
        notSold.filter((n) => n.merchant_id !== merchantId).length,
      "Harga toko",
      store,
    );
    return {
      dishes: dishes.map((d) => ({
        dish_id: d.dish_id,
        channel: d.channel,
        price: d.price === null ? null : String(d.price),
        is_available: d.is_available,
        name: d.name,
        base_price: String(d.base_price),
      })),
      options: options.map((o) => ({
        option_id: o.option_id,
        channel: o.channel,
        price_delta: String(o.price_delta),
        name: `${o.parent} – ${o.child}`,
        base_delta: String(o.base_delta),
      })),
      notSold: notSold.map((n) => ({ dish_id: n.dish_id, name: n.name })),
    };
  },
  // Keep: a dish or option price the target set itself stays; every other price follows the source.
  // Habis is not copied (PM, #421 and on #533): it is the target branch's own stock. An item the target
  // sold before the copy and still sells keeps its Habis per channel; any other row is Tersedia, so an
  // item the target starts selling because of the copy starts Tersedia. Other columns copy as they are.
  next: (source, target, ctx) => {
    const key = (d: { dish_id: string; channel: string }) => `${d.dish_id}:${d.channel}`;
    const notSoldBefore = new Set((target.notSold ?? []).map((n) => n.dish_id));
    const ownHabis = new Map(target.dishes.filter((d) => !d.is_available && !notSoldBefore.has(d.dish_id)).map((d) => [key(d), d]));
    const sold = (state: PricesState): PricesState => {
      const notSoldAfter = new Set((state.notSold ?? []).map((n) => n.dish_id));
      const habis = (d: { dish_id: string; channel: string }) => ownHabis.has(key(d)) && !notSoldAfter.has(d.dish_id);
      const dishes = state.dishes.map((d) => ({ ...d, is_available: !habis(d) }));
      // The target's Habis on a channel the source sets no price for: kept, at the base price.
      for (const [k, own] of ownHabis) {
        if (habis(own) && !dishes.some((d) => key(d) === k)) dishes.push({ ...own, price: null });
      }
      return { ...state, dishes };
    };
    if (!ctx.keepTargetPrices) return sold(source);
    const ownDish = new Map(target.dishes.filter((d) => d.price !== null).map((d) => [`${d.dish_id}:${d.channel}`, d]));
    const dishes = source.dishes.map((d) => {
      const own = ownDish.get(`${d.dish_id}:${d.channel}`);
      return own ? { ...d, price: own.price } : d;
    });
    for (const [k, own] of ownDish) {
      if (!dishes.some((d) => key(d) === k)) dishes.push(own);
    }
    const optionKey = (o: PricesState["options"][number]) => `${o.option_id}:${o.channel ?? ""}`;
    const ownOptions = new Map(target.options.map((o) => [optionKey(o), o]));
    const options = [...source.options.filter((o) => !ownOptions.has(optionKey(o))), ...ownOptions.values()];
    // Which items the store sells follows the source (#421).
    return sold({ dishes, options, notSold: source.notSold ?? [] });
  },
  kept: (source, target, ctx) => {
    // The target's own Habis on an item it sells before and after the copy stays (PM on #533), and the
    // preview names it (#552), whichever price choice is made.
    const notSold = new Set([...(target.notSold ?? []), ...(source.notSold ?? [])].map((n) => n.dish_id));
    const habis = target.dishes
      .filter((d) => !d.is_available && !notSold.has(d.dish_id))
      .map((d) => `${d.name} (${channelName(d.channel)}) Habis dipertahankan`);
    if (!ctx.keepTargetPrices) return habis;
    const theirs = new Map(source.dishes.map((d) => [`${d.dish_id}:${d.channel}`, d]));
    const prices = target.dishes
      .filter((d) => d.price !== null)
      .filter((d) => (theirs.get(`${d.dish_id}:${d.channel}`)?.price ?? d.base_price) !== d.price)
      .map((d) => `${d.name} (${channelName(d.channel)}) ${rupiah(d.price!)} dipertahankan`);
    return [...prices, ...habis];
  },
  rows: (state) => [
    ...state.dishes.map((d) => ({
      key: `dish:${d.dish_id}:${d.channel}`,
      label: `${d.name} (${channelName(d.channel)})`,
      value: `${d.price === null ? `harga dasar ${rupiah(d.base_price)}` : rupiah(d.price)}, ${d.is_available ? "tersedia" : "tidak tersedia"}`,
      fallback: `harga dasar ${rupiah(d.base_price)}, tersedia`,
      removed: `harga dasar ${rupiah(d.base_price)}, tersedia (harga khusus cabang ini dihapus)`,
    })),
    ...state.options.map((o) => ({
      key: `option:${o.option_id}:${o.channel ?? ""}`,
      label: `${o.name} (${o.channel ? channelName(o.channel) : "semua cara pesan"})`,
      value: signedRupiah(o.price_delta),
      fallback: `${signedRupiah(o.base_delta)} (harga semua toko)`,
    })),
    // #561: the branch's words, and removing the row means the branch starts selling the item.
    ...(state.notSold ?? []).map((n) => ({
      key: `not-sold:${n.dish_id}`,
      label: n.name,
      value: "tidak dijual di cabang ini",
      fallback: "dijual",
      removed: "mulai dijual, Tersedia",
    })),
  ],
  empty: "Harga dasar, semua item tersedia",
  records: (state) => [
    ...state.dishes.map((d) => ({ table: "store_dish_prices", key: `${d.dish_id}:${d.channel}`, value: { price: d.price, isAvailable: d.is_available } })),
    ...state.options.map((o) => ({ table: "option_price_overrides", key: `${o.option_id}:${o.channel ?? "all"}`, value: { priceDelta: o.price_delta } })),
    ...(state.notSold ?? []).map((n) => ({ table: "store_dish_not_sold", key: n.dish_id, value: { notSold: true } })),
  ],
  write: async (trx, ctx, state) => {
    const storeId = ctx.target.id;
    const merchantId = ctx.actor.merchantId;
    await trx
      .deleteFrom("store_dish_prices")
      .where("store_id", "=", storeId)
      .where("dish_id", "in", (eb) => eb.selectFrom("dishes").select("id").where("merchant_id", "=", merchantId))
      .execute();
    await trx
      .deleteFrom("option_price_overrides")
      .where("store_id", "=", storeId)
      .where("option_id", "in", (eb) => eb.selectFrom("customization_options").select("id").where("merchant_id", "=", merchantId))
      .execute();
    if (state.dishes.length) {
      await trx
        .insertInto("store_dish_prices")
        .values(state.dishes.map((d) => ({ store_id: storeId, dish_id: d.dish_id, channel: d.channel, price: d.price, is_available: d.is_available })))
        .execute();
    }
    if (state.options.length) {
      await trx
        .insertInto("option_price_overrides")
        .values(state.options.map((o) => ({ store_id: storeId, option_id: o.option_id, channel: o.channel, price_delta: o.price_delta })))
        .execute();
    }
    await trx
      .deleteFrom("store_dish_not_sold")
      .where("store_id", "=", storeId)
      .where("dish_id", "in", (eb) => eb.selectFrom("dishes").select("id").where("merchant_id", "=", merchantId))
      .execute();
    // A snapshot from before migration 0089 has no list: that store then sold every item.
    const notSold = state.notSold ?? [];
    if (notSold.length) {
      await trx
        .insertInto("store_dish_not_sold")
        .values(notSold.map((n) => ({ store_id: storeId, dish_id: n.dish_id })))
        .execute();
    }
  },
};

interface MenuState {
  schedules: {
    category_id: string | null;
    dish_id: string | null;
    day_of_week: number;
    start_time: string;
    end_time: string;
    always_on: boolean;
    name: string;
  }[];
  /** The store's own featured list, or the merchant's when the store has none (`inherited`), as guests see it. */
  featured: { inherited: boolean; dishes: { dish_id: string; name: string }[] };
}

const menuDisplay: GroupOps<MenuState> = {
  read: async (db, ctx, store) => {
    const merchantId = ctx.actor.merchantId;
    const schedules = await db
      .selectFrom("menu_schedules as ms")
      .leftJoin("categories as c", "c.id", "ms.category_id")
      .leftJoin("dishes as d", "d.id", "ms.dish_id")
      .select([
        "ms.category_id",
        "ms.dish_id",
        "ms.day_of_week",
        "ms.start_time",
        "ms.end_time",
        "ms.always_on",
        "c.name as category_name",
        "d.name as dish_name",
        "c.merchant_id as category_merchant",
        "d.merchant_id as dish_merchant",
      ])
      .where("ms.store_id", "=", store.id)
      .orderBy("ms.category_id")
      .orderBy("ms.dish_id")
      .orderBy("ms.day_of_week")
      .orderBy("ms.start_time")
      .execute();
    // As getFeatured reads it: the store's own list, else the merchant's.
    const listed = await db
      .selectFrom("featured_dishes as f")
      .innerJoin("dishes as d", "d.id", "f.dish_id")
      .select(["f.store_id", "f.dish_id", "d.name", "d.merchant_id"])
      .where("f.merchant_id", "=", merchantId)
      .where((eb) => eb.or([eb("f.store_id", "is", null), eb("f.store_id", "=", store.id)]))
      .orderBy("f.sort_order")
      .execute();
    const own = listed.filter((f) => f.store_id === store.id);
    const featured = own.length ? own : listed.filter((f) => f.store_id === null);
    refuseForeign(
      schedules.filter((s) => (s.category_merchant ?? s.dish_merchant) !== merchantId).length +
        featured.filter((f) => f.merchant_id !== merchantId).length,
      "Jadwal dan item unggulan",
      store,
    );
    return {
      schedules: schedules.map((s) => ({
        category_id: s.category_id,
        dish_id: s.dish_id,
        day_of_week: s.day_of_week,
        start_time: s.start_time,
        end_time: s.end_time,
        always_on: s.always_on,
        name: s.category_name ? `kategori ${s.category_name}` : `dish ${s.dish_name}`,
      })),
      featured: { inherited: !own.length, dishes: featured.map((f) => ({ dish_id: f.dish_id, name: f.name })) },
    };
  },
  next: (source) => source,
  rows: (state) => {
    const targets = new Map<string, MenuState["schedules"]>();
    for (const s of state.schedules) {
      const key = s.category_id ? `category:${s.category_id}` : `dish:${s.dish_id}`;
      targets.set(key, [...(targets.get(key) ?? []), s]);
    }
    const rows: Row[] = [...targets].map(([key, list]) => ({
      key: `schedule:${key}`,
      label: `Jadwal ${list[0].name}`,
      value: list.some((s) => s.always_on)
        ? "selalu tampil"
        : rangesText(list.map((s) => ({ day: s.day_of_week, open: s.start_time.slice(0, 5), close: s.end_time.slice(0, 5) }))),
      fallback: "ikut jadwal semua toko",
    }));
    const { inherited, dishes } = state.featured;
    if (dishes.length) {
      const names = dishes.map((f) => f.name).join(", ");
      rows.push({ key: "featured", label: "Item unggulan", value: inherited ? `${names} (ikut semua toko)` : names, fallback: "tidak ada" });
    }
    return rows;
  },
  empty: "Jadwal menu dan item unggulan mengikuti semua toko",
  records: (state, ctx) => {
    const schedules = new Map<string, unknown[]>();
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- name is for the preview, not a column
    for (const { name, ...s } of state.schedules) {
      const key = s.category_id ? `category:${s.category_id}` : `dish:${s.dish_id}`;
      schedules.set(key, [...(schedules.get(key) ?? []), s]);
    }
    return [
      ...[...schedules].map(([key, value]) => ({ table: "menu_schedules", key, value })),
      ...(state.featured.inherited ? [] : [{ table: "featured_dishes", key: ctx.target.id, value: state.featured.dishes.map((f) => f.dish_id) }]),
    ];
  },
  write: async (trx, ctx, state) => {
    const storeId = ctx.target.id;
    const merchantId = ctx.actor.merchantId;
    await trx
      .deleteFrom("menu_schedules")
      .where("store_id", "=", storeId)
      .where((eb) =>
        eb.or([
          eb("category_id", "in", eb.selectFrom("categories").select("id").where("merchant_id", "=", merchantId)),
          eb("dish_id", "in", eb.selectFrom("dishes").select("id").where("merchant_id", "=", merchantId)),
        ]),
      )
      .execute();
    await trx.deleteFrom("featured_dishes").where("merchant_id", "=", merchantId).where("store_id", "=", storeId).execute();
    if (state.schedules.length) {
      await trx
        .insertInto("menu_schedules")
        // eslint-disable-next-line @typescript-eslint/no-unused-vars -- name is for the preview, not a column
        .values(state.schedules.map(({ name, ...s }) => ({ ...s, store_id: storeId })))
        .execute();
    }
    if (!state.featured.inherited && state.featured.dishes.length) {
      await trx
        .insertInto("featured_dishes")
        .values(state.featured.dishes.map((f, index) => ({ merchant_id: merchantId, store_id: storeId, dish_id: f.dish_id, sort_order: index })))
        .execute();
    }
  },
};

const OPS = { hours, channels, settings, charges: chargeRules, payments: storePayments, prices, menu: menuDisplay };
const opsOf = (group: CopyGroup) => OPS[group] as unknown as GroupOps<unknown>;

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
    const blocked = copyGroupBlocked(group, can);
    if (blocked) throw new StoreCopyError(`Akun Anda tidak punya izin menyalin ${COPY_GROUP_INFO[group].label}. ${blocked}`);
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
  return {
    actor,
    source: strip(source),
    target: strip(target),
    today: localClock(now, target.timezone).date,
    merchantSettings: await getMerchantSettings(db, actor.merchantId),
    keepTargetPrices: request.keepTargetPrices ?? false,
    locked: lockedSettingKeys(can, whatsAppReceiptsAvailable()),
  };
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
  /** A rule the copied result would break at the target; the copy is refused while it stands. */
  problem: string | null;
}

export interface CopyPreview {
  source: StoreRef;
  target: StoreRef;
  groups: GroupPreview[];
  /** What the target keeps although the source differs, such as its own prices. */
  kept: string[];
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
      problem: p.problem,
    })),
    kept: planned.flatMap((p) => p.kept),
    fingerprint: fingerprint(planned),
  };
}

const FINGERPRINT = /^[0-9a-f]{64}$/;

/**
 * What staff read when a write fails: the rule a writer broke, or for a database constraint (a row
 * still pointed at by an old order, a row someone added meanwhile) the group it hit, never a raw error.
 */
function copyFailure(error: unknown, group?: CopyGroup): unknown {
  if (error instanceof PaymentConfigError || error instanceof StoreConfigError) return new StoreCopyError(error.message);
  const code = (error as { code?: unknown } | null)?.code;
  if (code !== "23503" && code !== "23505") return error;
  const what = group ? `Salinan ${COPY_GROUP_INFO[group].label} gagal` : "Salinan gagal";
  return new StoreCopyError(
    code === "23503"
      ? `${what}: data toko ini masih dipakai oleh transaksi lama.`
      : `${what}: data toko ini baru saja berubah. Lihat perubahan lagi sebelum menyalin.`,
  );
}

/**
 * Copies the chosen groups in one transaction. Only a copy that was previewed is applied: the
 * `fingerprint` from the preview is required, and refused when either store changed since. Groups
 * already equal are skipped, so running the same copy again writes nothing. Each changed group gets one
 * audit row on the target store.
 */
export async function copyStoreConfig(
  db: Kysely<DB>,
  actor: Actor,
  can: Can,
  request: CopyRequest & { fingerprint: string; batchId?: string },
  now: Date = new Date(),
): Promise<{ changed: CopyGroup[]; copyId: string | null; repeated: boolean }> {
  return db.transaction().execute(async (trx) => {
    const ctx = await prepare(trx, actor, can, request, now, true);
    // Both stores are locked now, so a repeat of the same batch waits for the first and finds its row.
    if (request.batchId) {
      const done = await trx
        .selectFrom("store_copies")
        .select("id")
        .where("merchant_id", "=", actor.merchantId)
        .where("batch_id", "=", request.batchId)
        .where("target_store_id", "=", ctx.target.id)
        .executeTakeFirst();
      if (done) return { changed: [], copyId: done.id, repeated: true };
    }
    if (!FINGERPRINT.test(request.fingerprint ?? "")) throw new StoreCopyError("Lihat perubahan dulu sebelum menyalin.");
    const planned = await planAll(trx, ctx, request.groups);
    if (request.fingerprint !== fingerprint(planned)) {
      throw new StoreCopyError("Data toko berubah sejak pratinjau. Lihat perubahan lagi sebelum menyalin.");
    }
    const changed = await applyPlanned(trx, ctx, planned);
    if (!request.batchId || !changed.length) return { changed, copyId: null, repeated: false };
    // The snapshot "Batalkan penyalinan" puts back, and the hash it checks first (ADR-059).
    // `copiedOn` is the target's business date at the copy: the hours group reads and restores closures from
    // that day, so an undo after the store's midnight compares and restores the same rows (review of #211).
    const snapshot = {
      ...Object.fromEntries(planned.filter((p) => changed.includes(p.group)).map((p) => [p.group, p.before])),
      [COPIED_ON]: ctx.today,
    };
    const row = await trx
      .insertInto("store_copies")
      .values({
        merchant_id: actor.merchantId,
        batch_id: request.batchId,
        source_store_id: ctx.source.id,
        target_store_id: ctx.target.id,
        groups: changed,
        keep_target_prices: ctx.keepTargetPrices,
        snapshot: JSON.stringify(snapshot),
        after_hash: await targetHash(trx, ctx, changed),
        changes: JSON.stringify(
          planned.filter((p) => p.changed).map((p) => ({ group: p.group, label: COPY_GROUP_INFO[p.group].label, rows: p.audits.length, kept: p.kept })),
        ),
        created_by: actor.membershipId,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { changed, copyId: row.id, repeated: false };
  });
}

/** The key in `store_copies.snapshot` that holds the target's business date at the copy (not a group). */
const COPIED_ON = "copiedOn";

/** The target's rows in the given groups, as the copy writes them, hashed: equal means nobody changed them. */
async function targetHash(db: Db, ctx: Context, groups: readonly CopyGroup[]): Promise<string> {
  const records: [CopyGroup, AuditRecord[]][] = [];
  for (const group of groups) {
    const ops = opsOf(group);
    records.push([group, ops.records(await ops.read(db, ctx, ctx.target), ctx)]);
  }
  return createHash("sha256").update(JSON.stringify(records)).digest("hex");
}

/**
 * "Batalkan penyalinan" (ADR-059): puts the target's snapshot back. Only the latest copy into that
 * store that is not undone, only while the store's copied rows are as the copy left them, and once.
 */
export async function undoStoreCopy(db: Kysely<DB>, actor: Actor, can: Can, copyId: string, now: Date = new Date()): Promise<{ target: StoreRef }> {
  if (!isUuid(copyId)) throw new StoreCopyError("Penyalinan tidak ditemukan.");
  return db.transaction().execute(async (trx) => {
    const copy = await trx
      .selectFrom("store_copies")
      .selectAll()
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", copyId)
      .executeTakeFirst();
    if (!copy) throw new StoreCopyError("Penyalinan tidak ditemukan.");
    const groups = parseCopyGroups(copy.groups);
    // Checks access to both stores and the permission of every group, and locks both rows.
    const prepared = await prepare(trx, actor, can, { sourceStoreId: copy.source_store_id, targetStoreId: copy.target_store_id, groups }, now, true);
    const snapshot = copy.snapshot as Record<string, unknown>;
    // The copy's own day, not the undo's: the hash and the closure restore both read from it.
    const copiedOn = snapshot[COPIED_ON];
    const ctx: Context = typeof copiedOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(copiedOn) ? { ...prepared, today: copiedOn } : prepared;
    const current = await trx
      .selectFrom("store_copies")
      .select(["id", "undone_at"])
      .where("id", "=", copyId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    if (current.undone_at) throw new StoreCopyError("Penyalinan ini sudah dibatalkan.");
    const latest = await trx
      .selectFrom("store_copies")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .where("target_store_id", "=", ctx.target.id)
      .where("undone_at", "is", null)
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .executeTakeFirstOrThrow();
    if (latest.id !== copyId) throw new StoreCopyError(`Hanya penyalinan terakhir ke ${ctx.target.name} yang bisa dibatalkan.`);
    if ((await targetHash(trx, ctx, groups)) !== copy.after_hash) {
      throw new StoreCopyError(`${ctx.target.name} sudah diubah setelah disalin, jadi penyalinan ini tidak bisa dibatalkan. Ubah langsung di halaman cabang.`);
    }
    for (const group of groups) {
      const ops = opsOf(group);
      try {
        await (ops.restore ?? ops.write)(trx, ctx, snapshot[group]);
      } catch (error) {
        throw copyFailure(error, group);
      }
      await trx
        .insertInto("settings_audit_log")
        .values({
          merchant_id: actor.merchantId,
          store_id: ctx.target.id,
          table_name: "store_copies",
          record_id: copyId,
          changed_by: actor.membershipId,
          changed_via: "web_admin",
          new_value: JSON.stringify({ undone: group }),
        })
        .execute();
    }
    if (groups.includes("channels") || groups.includes("payments")) {
      try {
        await checkStoreMethodsCoverage(trx, actor.merchantId, ctx.target);
      } catch (error) {
        throw copyFailure(error);
      }
    }
    await trx.updateTable("store_copies").set({ undone_at: now, undone_by: actor.membershipId }).where("id", "=", copyId).execute();
    return { target: ctx.target };
  });
}

/** The groups this staff member may copy, and the ones they may not, in `COPY_GROUPS` order. */
export function splitCopyGroups(can: Can): { copied: CopyGroup[]; skipped: CopyGroup[] } {
  return {
    copied: COPY_GROUPS.filter((group) => !copyGroupBlocked(group, can)),
    skipped: COPY_GROUPS.filter((group) => copyGroupBlocked(group, can)),
  };
}

/**
 * For a store being made in `trx` (ADR-059, "Salin dari cabang X"): every group this staff member may
 * copy, from `sourceStoreId`, without a preview: the new store has nothing of its own to lose. The
 * groups they may not copy are returned as `skipped`, so the form and the new store's page say so
 * (review of #202): a manager without `charge.config` must not believe the source's tax came along.
 */
export async function copyIntoNewStore(
  trx: Transaction<DB>,
  actor: Actor,
  can: Can,
  sourceStoreId: string,
  targetStoreId: string,
  now: Date = new Date(),
): Promise<{ copied: CopyGroup[]; skipped: CopyGroup[] }> {
  const { copied, skipped } = splitCopyGroups(can);
  if (copied.length) {
    const ctx = await prepare(trx, actor, can, { sourceStoreId, targetStoreId, groups: copied }, now, true);
    await applyPlanned(trx, ctx, await planAll(trx, ctx, copied));
  }
  // Every allowed group now matches the source, whether or not it had to change.
  return { copied, skipped };
}

/** Writes the changed groups with one audit row per changed row, then checks payment coverage. */
async function applyPlanned(trx: Transaction<DB>, ctx: Context, planned: readonly Planned[]): Promise<CopyGroup[]> {
  const { actor } = ctx;
  const problem = planned.find((p) => p.problem)?.problem;
  if (problem) throw new StoreCopyError(problem);
  const changed = planned.filter((p) => p.changed);
  for (const p of changed) {
    try {
      await p.write(trx);
    } catch (error) {
      throw copyFailure(error, p.group);
    }
    // One row per row of the target that the copy added, changed or removed, as the editors write them.
    for (const change of p.audits) {
      await trx
        .insertInto("settings_audit_log")
        .values({
          merchant_id: actor.merchantId,
          store_id: ctx.target.id,
          table_name: change.table,
          record_id: change.key,
          changed_by: actor.membershipId,
          changed_via: "web_admin",
          old_value: change.before === null ? null : JSON.stringify(change.before),
          new_value: JSON.stringify({ copiedFrom: ctx.source.id, value: change.after }),
        })
        .execute();
    }
  }
  // A copied channel or method list must still leave every paid-first channel an online method.
  if (changed.some((p) => p.group === "channels" || p.group === "payments")) {
    try {
      await checkStoreMethodsCoverage(trx, actor.merchantId, ctx.target);
    } catch (error) {
      throw copyFailure(error);
    }
  }
  return changed.map((p) => p.group);
}

// ---------------------------------------------------------------- one source, many targets

/** Targets per call; the Studio page sends larger choices in batches and shows progress. */
export const TARGETS_PER_CALL = 25;

export interface PushRequest {
  sourceStoreId: string;
  targetStoreIds: string[];
  groups: CopyGroup[];
  keepTargetPrices: boolean;
}

function checkTargets(ids: readonly string[]): string[] {
  const unique = [...new Set(ids)];
  if (!unique.length) throw new StoreCopyError("Pilih minimal satu cabang tujuan.");
  if (unique.length > TARGETS_PER_CALL) throw new StoreCopyError(`Paling banyak ${TARGETS_PER_CALL} cabang sekali kirim.`);
  return unique;
}

export type TargetPreview = { targetStoreId: string; preview: CopyPreview; error?: undefined } | { targetStoreId: string; preview?: undefined; error: string };

/** "Periksa": what the copy would change at each target. A refused target says why; the others still show. */
export async function previewStoreCopies(db: Kysely<DB>, actor: Actor, can: Can, request: PushRequest, now: Date = new Date()): Promise<TargetPreview[]> {
  const results: TargetPreview[] = [];
  for (const targetStoreId of checkTargets(request.targetStoreIds)) {
    try {
      results.push({ targetStoreId, preview: await previewStoreCopy(db, actor, can, { ...request, targetStoreId }, now) });
    } catch (error) {
      if (!(error instanceof StoreCopyError)) throw error;
      results.push({ targetStoreId, error: error.message });
    }
  }
  return results;
}

export interface TargetResult {
  targetStoreId: string;
  status: "copied" | "unchanged" | "failed";
  changed: CopyGroup[];
  copyId: string | null;
  error?: string;
}

/**
 * Copies to each target in its own transaction, so a refused target leaves the others copied. A batch
 * sent again (a retry, a double click) finds the copies it already made and writes nothing.
 */
export async function copyStoreToTargets(
  db: Kysely<DB>,
  actor: Actor,
  can: Can,
  request: PushRequest & { batchId: string; fingerprints: Record<string, string> },
  now: Date = new Date(),
): Promise<TargetResult[]> {
  if (!isUuid(request.batchId)) throw new StoreCopyError("Lihat perubahan dulu sebelum menyalin.");
  const results: TargetResult[] = [];
  for (const targetStoreId of checkTargets(request.targetStoreIds)) {
    try {
      const fingerprint = request.fingerprints[targetStoreId] ?? "";
      const done = await copyStoreConfig(db, actor, can, { ...request, targetStoreId, fingerprint }, now);
      const status = done.copyId ? "copied" : "unchanged";
      results.push({ targetStoreId, status, changed: done.changed, copyId: done.copyId });
    } catch (error) {
      if (!(error instanceof StoreCopyError)) throw error;
      results.push({ targetStoreId, status: "failed", changed: [], copyId: null, error: error.message });
    }
  }
  return results;
}

export interface CopyHistoryEntry {
  id: string;
  batchId: string;
  source: string;
  target: string;
  targetStoreId: string;
  /** The target branch's zone: one entry reads one clock whichever branch the page is opened from. */
  timeZone: string;
  by: string | null;
  at: Date;
  changes: { label: string; rows: number; kept: string[] }[];
  undoneAt: Date | null;
  /** The latest copy into its target that is not undone; only that one offers "Batalkan penyalinan". */
  latest: boolean;
}

/** Recent copies into stores this staff member manages, newest first. */
export async function listCopyHistory(db: Kysely<DB>, actor: Actor, limit = 30): Promise<CopyHistoryEntry[]> {
  const allowed = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  if (allowed && !allowed.size) return [];
  const rows = await db
    .selectFrom("store_copies as c")
    .innerJoin("stores as src", "src.id", "c.source_store_id")
    .innerJoin("stores as dst", "dst.id", "c.target_store_id")
    .leftJoin("memberships as m", "m.id", "c.created_by")
    .leftJoin("users as u", "u.id", "m.user_id")
    .select(["c.id", "c.batch_id", "c.target_store_id", "c.created_at", "c.undone_at", "c.changes", "src.name as source", "dst.name as target", "dst.timezone as tz", "u.full_name as by"])
    .select((eb) =>
      eb
        .not(
          eb.exists(
            eb
              .selectFrom("store_copies as newer")
              .select("newer.id")
              .whereRef("newer.target_store_id", "=", "c.target_store_id")
              .where("newer.undone_at", "is", null)
              // The same order as undoStoreCopy's "latest" (created_at, then id), so a tie offers one undo.
              .where((eb) =>
                eb.or([
                  eb("newer.created_at", ">", eb.ref("c.created_at")),
                  eb.and([eb("newer.created_at", "=", eb.ref("c.created_at")), eb("newer.id", ">", eb.ref("c.id"))]),
                ]),
              ),
          ),
        )
        .as("latest"),
    )
    .where("c.merchant_id", "=", actor.merchantId)
    .$if(allowed !== null, (q) => q.where("c.target_store_id", "in", [...allowed!]))
    .orderBy("c.created_at", "desc")
    .limit(limit)
    .execute();
  return rows.map((r) => ({
    id: r.id,
    batchId: r.batch_id,
    source: r.source,
    target: r.target,
    targetStoreId: r.target_store_id,
    timeZone: r.tz,
    by: r.by,
    at: new Date(r.created_at),
    changes: (r.changes as { label: string; rows: number; kept: string[] }[]) ?? [],
    undoneAt: r.undone_at ? new Date(r.undone_at) : null,
    latest: Boolean(r.latest) && !r.undone_at,
  }));
}
