/**
 * The ordering settings a merchant sets once and a store may override. One list drives parsing,
 * saving and the Servana Studio forms, so a new setting is added in one place.
 * Pure: no database access, so every rule is tested without a server.
 */

import { BACK_URL_MAX, checkBackUrl } from "@/lib/ordering/back-link";
import { BUZZER_HARD_MAX } from "@/lib/ordering/buzzer";
import { GUEST_MAX_DEPTH, GUEST_MAX_QTY } from "@/lib/ordering/guest-order";

/**
 * One choice of an enum setting. A hidden one is still a valid stored value but is not offered: Studio
 * shows the choice it `actsAs` (what the app really does with it) and a save leaves the stored value
 * as it is unless the owner picks another choice (#402, "Email" until email receipts are sent).
 */
export interface EnumOption {
  value: string;
  label: string;
  hidden?: { actsAs: string };
}

/** The choices Studio offers, without hidden ones. */
export const shownOptions = (options: readonly EnumOption[]) => options.filter((option) => !option.hidden);

/** The offered choice a stored value shows as: itself, or what a hidden choice acts as. */
export function shownChoice(options: readonly EnumOption[], value: string): string {
  return options.find((option) => option.value === value)?.hidden?.actsAs ?? value;
}

type SettingKind =
  | { type: "enum"; options: readonly EnumOption[] }
  | { type: "int"; min: number; max: number; unit?: string; optional?: boolean }
  | { type: "bool" }
  | { type: "time" }
  | { type: "text"; max: number; pattern?: RegExp; patternHint?: string; optional?: boolean; upper?: boolean }
  /** An optional https link, checked by `checkBackUrl`. */
  | { type: "url"; max: number };

export interface SettingField {
  key: SettingKey;
  label: string;
  help?: string;
  group: SettingGroup;
  kind: SettingKind;
  /** Only the merchant sets it; stores always follow. */
  merchantOnly?: boolean;
  /**
   * A permission needed to change it on top of `store.write`: its code, and its name as the Roles page
   * shows it (the `permissions.description` seeded with it). Staff without it see the value but cannot
   * change it, on the form, past it, or through a copy from another store (`lockedSettingKeys`).
   * On the form every input of a locked setting is disabled, the hidden "false" of a yes/no too, so the
   * form sends nothing for it and `readSettingsForm` leaves it out: a locked setting never blocks a
   * save of the others (review of #391).
   */
  permission?: { code: string; name: string };
  /**
   * No code reads it yet, so Studio does not show it until it works (#368). Its stored value is kept:
   * the forms neither show nor read it, and no migration rewrites it (DEFAULTS RULE).
   */
  hidden?: true;
  /**
   * It does something only once WhatsApp can send: until then Studio shows it disabled with
   * `WHATSAPP_PENDING_NOTE`, and the server refuses a change to it like any locked setting (#402).
   */
  needsWhatsApp?: true;
}

export type SettingGroup = "guest_page" | "numbering" | "payment" | "acceptance" | "schedule" | "customer" | "menu" | "receipt" | "counter" | "printing";

export const SETTING_GROUPS: readonly { id: SettingGroup; title: string }[] = [
  { id: "menu", title: "Menu untuk tamu" },
  { id: "guest_page", title: "Halaman tamu" },
  { id: "customer", title: "Data tamu" },
  { id: "payment", title: "Pembayaran" },
  { id: "acceptance", title: "Menerima pesanan" },
  { id: "schedule", title: "Waktu dan kapasitas" },
  { id: "numbering", title: "Nomor pesanan" },
  { id: "receipt", title: "Struk" },
  { id: "counter", title: "Kasir di Servana Counter" },
  { id: "printing", title: "Cetak di Servana Counter" },
];

export const SETTING_KEYS = [
  "web_ordering_mode",
  "sold_out_display",
  "allow_item_notes",
  "max_qty_per_item",
  "max_modifier_depth",
  "allow_guest",
  "show_name",
  "require_name",
  "show_phone",
  "require_phone",
  "require_otp",
  "require_email",
  "tracking_consent_required",
  "payment_timeout_min",
  "accept_mode",
  "accept_timeout_min",
  "customer_can_cancel",
  "default_prep_min",
  "slot_min",
  "max_orders_per_slot",
  "last_order_before_close_min",
  "business_day_cutoff",
  "order_number_mode",
  "queue_prefix",
  "queue_start",
  "queue_reset",
  "buzzer_mode",
  "buzzer_max",
  "receipt_channel",
  "receipt_footer",
  "email_receipts_enabled",
  "notify_sound",
  "guest_landing",
  "back_url",
  "print_takeaway_receipt",
  "print_shift_sales",
  "print_table_checker",
  "print_sold_out",
  "discount_pin_over_percent",
] as const;

export type SettingKey = (typeof SETTING_KEYS)[number];
export type SettingValue = string | number | boolean | null;
export type SettingValues = Record<SettingKey, SettingValue>;

const yes = { type: "bool" } as const;

export const SETTING_FIELDS: readonly SettingField[] = [
  {
    key: "web_ordering_mode",
    label: "Mode Servana Order",
    group: "menu",
    kind: {
      type: "enum",
      options: [
        { value: "order", label: "Tamu bisa memesan" },
        { value: "view_only", label: "E-menu: tamu hanya melihat menu" },
      ],
    },
  },
  {
    key: "sold_out_display",
    label: "Item yang habis",
    group: "menu",
    kind: {
      type: "enum",
      options: [
        { value: "show_disabled", label: "Tetap tampil, ditandai habis" },
        { value: "hide", label: "Disembunyikan" },
      ],
    },
  },
  { key: "allow_item_notes", label: "Tamu boleh menulis catatan untuk dapur", group: "menu", kind: yes },
  { key: "max_qty_per_item", label: "Jumlah maksimal per item", group: "menu", kind: { type: "int", min: 1, max: GUEST_MAX_QTY } },
  {
    key: "max_modifier_depth",
    label: "Tingkat pilihan maksimal",
    // Capped at what a guest can order (ORD-13, PM C2.2): a deeper level would be saved and then silently not shown.
    // A saved number above the cap (the column allows 10) stays until changed, and the form says so (overMaxHint).
    help: `Berapa tingkat pilihan di dalam pilihan, paling banyak ${GUEST_MAX_DEPTH}. Kasir dan halaman tamu mengikuti angka ini.`,
    group: "menu",
    kind: { type: "int", min: 1, max: GUEST_MAX_DEPTH, unit: "tingkat" },
    merchantOnly: true,
  },
  { key: "allow_guest", label: "Tamu boleh memesan tanpa akun", group: "customer", kind: yes },
  {
    key: "show_name",
    label: "Tanyakan nama di checkout",
    help: "Mati: kolom nama tidak muncul dan nama yang dikirim diabaikan. Nyala dan 'Wajib isi nama' mati: boleh dikosongkan.",
    group: "customer",
    kind: yes,
  },
  { key: "require_name", label: "Wajib isi nama", group: "customer", kind: yes },
  {
    key: "show_phone",
    label: "Tanyakan nomor HP di checkout",
    help: "Mati: kolom nomor HP tidak muncul dan OVO tidak ditawarkan karena butuh nomor HP. Struk lewat WhatsApp dan poin lewat nomor juga tidak berjalan untuk tamu yang tidak masuk.",
    group: "customer",
    kind: yes,
  },
  { key: "require_phone", label: "Wajib isi nomor HP", group: "customer", kind: yes },
  {
    key: "require_otp",
    label: "Nomor HP wajib diverifikasi OTP",
    help: "Aktif setelah penyedia SMS/WhatsApp tersambung.",
    group: "customer",
    kind: yes,
  },
  { key: "require_email", label: "Wajib isi email", group: "customer", kind: yes },
  {
    key: "tracking_consent_required",
    label: "Minta izin sebelum menyimpan data tamu untuk promosi",
    group: "customer",
    kind: yes,
    merchantOnly: true,
  },
  {
    key: "payment_timeout_min",
    label: "Batas waktu bayar",
    help: "Pesanan yang belum dibayar dibatalkan setelah waktu ini.",
    group: "payment",
    kind: { type: "int", min: 1, max: 120, unit: "menit" },
  },
  {
    key: "accept_mode",
    label: "Pesanan masuk",
    group: "acceptance",
    kind: {
      type: "enum",
      options: [
        { value: "auto", label: "Langsung diterima" },
        { value: "manual", label: "Kasir menerima dulu" },
      ],
    },
    hidden: true,
  },
  {
    key: "accept_timeout_min",
    label: "Batas waktu kasir menerima",
    help: "Hanya untuk mode kasir menerima dulu.",
    group: "acceptance",
    kind: { type: "int", min: 1, max: 60, unit: "menit" },
    hidden: true,
  },
  { key: "customer_can_cancel", label: "Tamu boleh membatalkan sebelum pesanan diterima", group: "acceptance", kind: yes, hidden: true },
  { key: "default_prep_min", label: "Perkiraan waktu siap", group: "schedule", kind: { type: "int", min: 1, max: 240, unit: "menit" } },
  { key: "slot_min", label: "Panjang slot waktu pesanan", group: "schedule", kind: { type: "int", min: 5, max: 120, unit: "menit" } },
  {
    key: "max_orders_per_slot",
    label: "Pesanan maksimal per slot",
    help: "Kosongkan kalau tidak dibatasi.",
    group: "schedule",
    kind: { type: "int", min: 1, max: 1000, optional: true },
  },
  {
    key: "last_order_before_close_min",
    label: "Pesanan terakhir sebelum tutup",
    group: "schedule",
    kind: { type: "int", min: 0, max: 240, unit: "menit" },
  },
  {
    key: "business_day_cutoff",
    label: "Pergantian hari buku",
    help: "Pesanan sebelum jam ini masuk laporan hari sebelumnya.",
    group: "schedule",
    kind: { type: "time" },
  },
  {
    key: "order_number_mode",
    label: "Nomor pesanan untuk tamu",
    group: "numbering",
    kind: {
      type: "enum",
      options: [
        { value: "queue", label: "Nomor antrian (A-001)" },
        { value: "table", label: "Nomor meja" },
        { value: "name", label: "Nama tamu" },
      ],
    },
  },
  {
    key: "queue_prefix",
    label: "Awalan nomor antrian",
    group: "numbering",
    kind: { type: "text", max: 4, pattern: /^[A-Z0-9]{1,4}$/, patternHint: "1–4 huruf besar atau angka", upper: true },
  },
  { key: "queue_start", label: "Nomor antrian mulai dari", group: "numbering", kind: { type: "int", min: 1, max: 9999 } },
  {
    key: "queue_reset",
    label: "Nomor antrian diulang",
    group: "numbering",
    kind: {
      type: "enum",
      options: [
        { value: "daily", label: "Setiap hari" },
        { value: "never", label: "Tidak pernah" },
      ],
    },
  },
  {
    key: "buzzer_mode",
    label: "Nomor buzzer",
    help: "Tamu bawa pulang dan makan di tempat tanpa meja mengetik nomor yang tertera di buzzer. Pesanan dari QR meja tidak ditanya, begitu juga pesanan terjadwal. Satu nomor hanya untuk satu pesanan yang belum selesai.",
    group: "numbering",
    kind: {
      type: "enum",
      options: [
        { value: "off", label: "Mati" },
        { value: "required", label: "Wajib diisi tamu" },
        { value: "optional", label: "Boleh dikosongkan" },
      ],
    },
  },
  {
    key: "buzzer_max",
    label: "Nomor buzzer tertinggi",
    help: `Tamu mengisi angka 1 sampai nomor ini. Samakan dengan jumlah buzzer di toko. Paling tinggi ${BUZZER_HARD_MAX}.`,
    group: "numbering",
    kind: { type: "int", min: 1, max: BUZZER_HARD_MAX },
  },
  {
    key: "receipt_channel",
    label: "Kirim struk digital lewat",
    group: "receipt",
    kind: {
      type: "enum",
      options: [
        { value: "whatsapp", label: "WhatsApp" },
        // Nothing sends an email receipt yet: not offered, and a stored "email" sends nothing (PM ordering, #592).
        { value: "email", label: "Email", hidden: { actsAs: "none" } },
        { value: "none", label: "Tidak dikirim" },
      ],
    },
    help: "Struk dikirim ke tamu yang mengisi nomor HP.",
    needsWhatsApp: true,
  },
  { key: "receipt_footer", label: "Catatan di bawah struk", group: "receipt", kind: { type: "text", max: 300, optional: true } },
  {
    key: "email_receipts_enabled",
    label: "Kirim struk lewat email",
    help: "Tamu yang sudah mengonfirmasi emailnya menerima struk lewat email, dua menit setelah struk WhatsApp. Kalau mati, tidak ada struk email dari merchant ini. Pengiriman email juga harus aktif di platform.",
    group: "receipt",
    kind: yes,
    merchantOnly: true,
  },
  { key: "notify_sound", label: "Bunyi saat pesanan masuk", group: "receipt", kind: yes },
  {
    key: "guest_landing",
    label: "Link merchant dan toko membuka",
    help: "QR meja selalu langsung membuka menu meja.",
    group: "guest_page",
    kind: {
      type: "enum",
      options: [
        { value: "menu", label: "Langsung ke menu" },
        { value: "welcome", label: "Halaman sambutan dulu" },
      ],
    },
  },
  {
    key: "back_url",
    label: "Link kembali (Back URL)",
    help: "Misalnya situs merchant. Tamu melihat tombol “Kembali ke …” di bagian atas halaman. Harus https://.",
    group: "guest_page",
    kind: { type: "url", max: BACK_URL_MAX },
  },
  {
    key: "print_takeaway_receipt",
    label: "Cetak struk untuk pesanan bawa pulang",
    help: "Struk tercetak otomatis saat kasir menerima pembayaran yang melunasi pesanan. Kalau mati, kasir tetap bisa mencetaknya dari menu Pesanan.",
    group: "printing",
    kind: yes,
  },
  {
    key: "print_shift_sales",
    label: "Cetak info penjualan di laporan shift",
    help: "Jumlah pesanan, total penjualan, diskon dan rincian per metode bayar. Kalau mati, laporan yang dicetak saat tutup shift hanya memuat hitungan kas laci, termasuk penjualan tunai.",
    group: "printing",
    kind: yes,
  },
  {
    key: "print_table_checker",
    label: "Cetak Table Checker",
    help: "Untuk pesanan meja: daftar item dan pilihannya tanpa harga, tercetak sekali di printer struk saat pesanan dikirim ke dapur. Kasir bisa mencetak ulang dari menu Pesanan.",
    group: "printing",
    kind: yes,
  },
  {
    key: "print_sold_out",
    label: "Cetak saat item habis",
    help: "Catatan singkat di printer dapur (atau printer struk kalau tidak ada printer dapur) saat staf menandai item habis atau tersedia lagi, dari Counter maupun Studio.",
    group: "printing",
    kind: yes,
  },
  {
    // ADR-057: above this share of the subtotal even staff with `order.discount` need a manager's PIN
    // (online). Stored since 0047 with default 20; the field only shows and changes it.
    key: "discount_pin_over_percent",
    label: "Diskon manual tanpa PIN maksimal (%)",
    help: "Diskon manual di kasir yang melebihi persen subtotal ini perlu PIN manajer, juga untuk staf yang boleh memberi diskon. Semua diskon manual di satu pesanan dijumlahkan. 0: selalu perlu PIN. 100: tidak pernah.",
    group: "counter",
    kind: { type: "int", min: 0, max: 100 },
    // The owner and the store manager hold it by default; a role that only edits store settings does not.
    permission: { code: "order.discount", name: "Beri diskon manual dengan alasan" },
  },
];

export const FIELD_BY_KEY = new Map(SETTING_FIELDS.map((field) => [field.key, field]));
export const STORE_FIELDS = SETTING_FIELDS.filter((field) => !field.merchantOnly);
/** What Studio's settings forms show and read back: every setting but the hidden ones. */
export const SHOWN_FIELDS = SETTING_FIELDS.filter((field) => !field.hidden);
export const SHOWN_STORE_FIELDS = STORE_FIELDS.filter((field) => !field.hidden);

/**
 * Reads what a settings form sends. A store form sends `mode:<key>` = inherit|own; "inherit" clears the
 * override. The merchant form sends every value it shows. Only shown settings are read: an unticked
 * checkbox sends nothing, so reading a hidden one would save it as false (#368).
 */
export function readSettingsForm(
  formData: FormData,
  perStore: boolean,
): { ok: true; changes: Partial<Record<SettingKey, SettingValue>> } | { ok: false; error: string } {
  const changes: Partial<Record<SettingKey, SettingValue>> = {};
  for (const fieldDef of perStore ? SHOWN_STORE_FIELDS : SHOWN_FIELDS) {
    const key = fieldDef.key;
    if (perStore && formData.get(`mode:${key}`) !== "own") {
      if (formData.has(`mode:${key}`)) changes[key] = null;
      continue;
    }
    // Not on the form, or locked (its inputs are disabled, so nothing is sent): left as it is. A shown
    // yes/no always sends its hidden "false", so an unticked checkbox still reads as false.
    if (!formData.has(key)) continue;
    // An unticked checkbox sends nothing; the hidden "false" before it carries the value.
    const values = formData.getAll(key).map(String);
    const raw = fieldDef.kind.type === "bool" ? (values.includes("true") ? "true" : "false") : (values[0] ?? "");
    if (fieldDef.kind.type === "enum") {
      const kept = formData.get(`kept:${key}`);
      // A stored hidden choice shown as what it acts as, left as it was: keep the stored value.
      if (typeof kept === "string" && raw === shownChoice(fieldDef.kind.options, kept) && kept !== raw) continue;
      if (fieldDef.kind.options.some((option) => option.hidden && option.value === raw)) {
        return { ok: false, error: `${fieldDef.label}: pilihan tidak dikenal.` };
      }
    }
    const saved = formData.get(`saved:${key}`);
    const parsed = parseSetting(fieldDef, raw, typeof saved === "string" ? saved : undefined);
    if (!parsed.ok) return parsed;
    changes[key] = parsed.value;
  }
  return { ok: true, changes };
}

/**
 * The settings this viewer may see but not change: by the extra permission each needs, and the ones
 * that wait for WhatsApp while it cannot send (`whatsAppReceiptsAvailable`, read by the caller so this
 * module stays free of server-only code).
 */
export function lockedSettingKeys(can: (permission: string) => boolean, whatsAppReady: boolean): SettingKey[] {
  return SETTING_FIELDS.filter((field) => (field.permission && !can(field.permission.code)) || (field.needsWhatsApp && !whatsAppReady)).map(
    (field) => field.key,
  );
}

export const WHATSAPP_PENDING_NOTE = "Aktif setelah WhatsApp tersambung.";

/** Why a locked setting cannot be changed: the permission it needs, by the name staff see on Roles, or WhatsApp. */
export const lockedSettingNote = (field: SettingField) =>
  field.permission ? `Perlu izin “${field.permission.name}” untuk mengubahnya.` : field.needsWhatsApp ? WHATSAPP_PENDING_NOTE : "";
/** The refusal when a locked setting arrives changed anyway. */
export const lockedSettingMessage = (field: SettingField) => `${field.label}: ${lockedSettingNote(field)}`;

export type ParsedSetting = { ok: true; value: SettingValue } | { ok: false; error: string };

/**
 * A saved number above what the field now allows, e.g. a "Jumlah maksimal per item" of 100 kept from
 * before its maximum became 50 (#216). The form shows it next to the field, and the save says the same,
 * so a save of another setting on the page is not refused without a reason.
 */
export function overMaxHint(field: SettingField, value: SettingValue): string | null {
  const kind = field.kind;
  if (kind.type !== "int" || typeof value !== "number" || value <= kind.max) return null;
  const unit = kind.unit ? ` ${kind.unit}` : "";
  return `Sekarang ${value}${unit}, maksimal ${kind.max}${unit}. Turunkan dulu.`;
}

/**
 * Reads one submitted value. Empty means "no value": allowed for optional fields only. `saved` is the
 * value the form was shown with: when the refused number is that saved one, the error says so ("Sekarang
 * 100, maksimal 50"); a number the owner just typed gets the plain range (#267). It only picks the
 * wording, never whether the value is accepted.
 */
export function parseSetting(field: SettingField, raw: string, saved?: string): ParsedSetting {
  const input = raw.trim();
  const kind = field.kind;
  switch (kind.type) {
    case "bool":
      if (input === "true") return { ok: true, value: true };
      if (input === "false") return { ok: true, value: false };
      return { ok: false, error: `${field.label}: pilih ya atau tidak.` };
    case "enum":
      return kind.options.some((option) => option.value === input)
        ? { ok: true, value: input }
        : { ok: false, error: `${field.label}: pilihan tidak dikenal.` };
    case "int": {
      if (input === "" && kind.optional) return { ok: true, value: null };
      if (!/^\d+$/.test(input)) return { ok: false, error: `${field.label}: isi angka bulat.` };
      const value = Number(input);
      if (value > kind.max && saved !== undefined && saved.trim() === input) return { ok: false, error: `${field.label}: ${overMaxHint(field, value)}` };
      if (value < kind.min || value > kind.max) {
        return { ok: false, error: `${field.label}: antara ${kind.min} dan ${kind.max}${kind.unit ? ` ${kind.unit}` : ""}.` };
      }
      return { ok: true, value };
    }
    case "time": {
      const match = /^([01]\d|2[0-3]):([0-5]\d)(?::00)?$/.exec(input);
      return match ? { ok: true, value: `${match[1]}:${match[2]}` } : { ok: false, error: `${field.label}: format jam JJ:MM.` };
    }
    case "text": {
      const value = kind.upper ? input.toUpperCase() : input;
      if (value === "") return kind.optional ? { ok: true, value: null } : { ok: false, error: `${field.label} wajib diisi.` };
      if (value.length > kind.max) return { ok: false, error: `${field.label}: maksimal ${kind.max} karakter.` };
      if (kind.pattern && !kind.pattern.test(value)) return { ok: false, error: `${field.label}: ${kind.patternHint ?? "format salah"}.` };
      return { ok: true, value };
    }
    case "url": {
      if (input === "") return { ok: true, value: null };
      const checked = checkBackUrl(input);
      if (checked.ok) return { ok: true, value: checked.url };
      if (checked.problem === "length") return { ok: false, error: `${field.label}: maksimal ${kind.max} karakter.` };
      if (checked.problem === "https") return { ok: false, error: `${field.label}: harus diawali https://.` };
      return { ok: false, error: `${field.label}: tulis link lengkap, misalnya https://contoh.co.id.` };
    }
  }
}

/** Normalises a value read from the database into the form value it came from (times lose seconds). */
export function fromDb(key: SettingKey, value: unknown): SettingValue {
  if (value === null || value === undefined) return null;
  if (FIELD_BY_KEY.get(key)?.kind.type === "time") return String(value).slice(0, 5);
  return value as SettingValue;
}

/** Rules across settings, checked on the values a store actually uses. Returns the first problem. */
export function crossCheck(values: SettingValues): string | null {
  if (values.require_name && values.show_name === false) return "Nama disembunyikan, jadi tidak bisa wajib. Matikan 'Wajib isi nama' atau tampilkan kolomnya.";
  if (values.require_phone && values.show_phone === false) return "Nomor HP disembunyikan, jadi tidak bisa wajib. Matikan 'Wajib isi nomor HP' atau tampilkan kolomnya.";
  if (values.require_otp && !values.require_phone) return "OTP butuh nomor HP. Nyalakan 'Tanyakan nomor HP di checkout' dan 'Wajib isi nomor HP' dulu.";
  if (!values.allow_guest && !values.require_phone && !values.require_email) {
    return "Tanpa pesan sebagai tamu, tamu perlu nomor HP atau email untuk masuk. Wajibkan salah satunya.";
  }
  // "Kirim struk digital lewat" refuses nothing (#402): a receipt goes to the guests who left a number,
  // and every merchant's stored "WhatsApp" was never chosen, so it must not block a save of another
  // setting, least of all while WhatsApp is not connected and the owner cannot change it.
  return null;
}

/** A store's value where it has one, the merchant's otherwise. */
export function mergeSettings(merchant: SettingValues, store: Partial<Record<SettingKey, SettingValue>>): SettingValues {
  const result = { ...merchant };
  for (const field of STORE_FIELDS) {
    const value = store[field.key];
    if (value !== null && value !== undefined) result[field.key] = value;
  }
  return result;
}
