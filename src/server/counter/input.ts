import { normalizeMobilePhone, normalizePhone } from "@/lib/contact";
import { TENDERED_MAX_RUPIAH } from "@/lib/counter/cash";
import { CounterError } from "./errors";

/*
 * Small parsers for request bodies. Every value from the device is checked here before a query sees
 * it; a failure names the field so the app can point at it.
 */

export type Parser<T> = (value: unknown, path: string) => T;

const fail = (path: string, message: string): never => {
  throw new CounterError("invalid_input", `${path || "body"}: ${message}`, { field: path });
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Largest rupiah amount the API accepts: Rp100 miliar, far above any till, well inside int8 and JS numbers. */
export const RUPIAH_MAX = 100_000_000_000;

export function string(opts: { min?: number; max?: number } = {}): Parser<string> {
  const min = opts.min ?? 1;
  const max = opts.max ?? 500;
  return (value, path) => {
    if (typeof value !== "string") return fail(path, "harus teks");
    const text = value.trim();
    if (text.length < min) return fail(path, min === 1 ? "wajib diisi" : `minimal ${min} karakter`);
    if (text.length > max) return fail(path, `maksimal ${max} karakter`);
    return text;
  };
}

/** A phone number, stored as E.164 so CRM finds the same member however it was typed. */
export const phone: Parser<string> = (value, path) => {
  if (typeof value !== "string" || value.length > 20) return fail(path, "harus nomor HP");
  return normalizePhone(value) ?? fail(path, "nomor HP tidak valid");
};

/**
 * A guest's Indonesian mobile number (QA m2 on #610), for what the till does with a number on its own:
 * "Cari", the member code, the struk. `order.create` keeps `phone`, so an order queued offline by an
 * older Counter is never refused at sync; the till's own cart field checks this rule before sending.
 */
export const mobilePhone: Parser<string> = (value, path) => {
  if (typeof value !== "string" || value.length > 20) return fail(path, "harus nomor HP");
  return normalizeMobilePhone(value) ?? fail(path, "nomor HP belum benar, misalnya 0812 3456 7890");
};

export const uuid: Parser<string> = (value, path) =>
  typeof value === "string" && UUID.test(value) ? value.toLowerCase() : fail(path, "harus UUID");

export function int(opts: { min?: number; max?: number } = {}): Parser<number> {
  const min = opts.min ?? 0;
  const max = opts.max ?? Number.MAX_SAFE_INTEGER;
  return (value, path) => {
    if (typeof value !== "number" || !Number.isInteger(value)) return fail(path, "harus bilangan bulat");
    if (value < min) return fail(path, `minimal ${min}`);
    if (value > max) return fail(path, `maksimal ${max}`);
    return value;
  };
}

/** Integer rupiah, never a float (CLAUDE.md). */
export const rupiah = int({ min: 0, max: RUPIAH_MAX });
export const positiveRupiah = int({ min: 1, max: RUPIAH_MAX });
/** Cash handed over for one payment: the ceiling the till field uses, so a typo like Rp99 miliar never reaches a receipt (#1391). */
export const tenderedRupiah = int({ min: 1, max: TENDERED_MAX_RUPIAH });

/** A stock quantity with at most three decimals, returned as the exact decimal string for numeric(12,3). */
export function quantity(opts: { allowNegative?: boolean; allowZero?: boolean } = {}): Parser<string> {
  return (value, path) => {
    const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
    if (!/^-?\d{1,9}(\.\d{1,3})?$/.test(text)) return fail(path, "harus angka dengan paling banyak 3 desimal");
    const n = Number(text);
    if (n < 0 && !opts.allowNegative) return fail(path, "tidak boleh negatif");
    if (n === 0 && !opts.allowZero) return fail(path, "tidak boleh nol");
    return n.toFixed(3);
  };
}

export const boolean: Parser<boolean> = (value, path) =>
  typeof value === "boolean" ? value : fail(path, "harus true atau false");

export function oneOf<const T extends string>(values: readonly T[]): Parser<T> {
  return (value, path) =>
    typeof value === "string" && (values as readonly string[]).includes(value)
      ? (value as T)
      : fail(path, `harus salah satu dari ${values.join(", ")}`);
}

/** An ISO 8601 time with an offset, as the device clock wrote it. */
export const dateTime: Parser<Date> = (value, path) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return fail(path, "harus waktu ISO 8601 dengan zona waktu");
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fail(path, "waktu tidak valid") : date;
};

export const date: Parser<string> = (value, path) => {
  if (typeof value !== "string" || !DATE.test(value)) return fail(path, "harus tanggal YYYY-MM-DD");
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? fail(path, "tanggal tidak valid") : value;
};

export function optional<T>(parser: Parser<T>): Parser<T | undefined> {
  return (value, path) => (value === undefined || value === null ? undefined : parser(value, path));
}

export function array<T>(parser: Parser<T>, opts: { min?: number; max?: number } = {}): Parser<T[]> {
  const min = opts.min ?? 0;
  const max = opts.max ?? 200;
  return (value, path) => {
    if (!Array.isArray(value)) return fail(path, "harus daftar");
    if (value.length < min) return fail(path, `minimal ${min} isi`);
    if (value.length > max) return fail(path, `maksimal ${max} isi`);
    return value.map((item, index) => parser(item, `${path}[${index}]`));
  };
}

type Shape = Record<string, Parser<unknown>>;
type Parsed<S extends Shape> = { [K in keyof S]: ReturnType<S[K]> };

/** An object with exactly these fields; unknown fields are refused so a typo is not silently ignored. */
export function object<S extends Shape>(shape: S): Parser<Parsed<S>> {
  return (value, path) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return fail(path, "harus objek");
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (!(key in shape)) fail(path ? `${path}.${key}` : key, "tidak dikenal");
    }
    const out: Record<string, unknown> = {};
    for (const [key, parser] of Object.entries(shape)) {
      const parsed = parser(record[key], path ? `${path}.${key}` : key);
      if (parsed !== undefined) out[key] = parsed;
    }
    return out as Parsed<S>;
  };
}

/** Recursive parsers (customizations inside customizations) refer to themselves through this. */
export function lazy<T>(get: () => Parser<T>): Parser<T> {
  return (value, path) => get()(value, path);
}

export function parse<T>(parser: Parser<T>, value: unknown): T {
  return parser(value, "");
}
