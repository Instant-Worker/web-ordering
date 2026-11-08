import "server-only";
import type { Kysely, Transaction } from "kysely";
import { isDisplayFont, normalizeHex, type BrandColors } from "@/lib/brand/palette";
import {
  THEME_TEMPLATES,
  applyTemplateToSelection,
  getTemplate,
  normalizeSelection,
  resolveThemeSelection,
  sanitizeOverrides,
  validateTheme,
  type ApplyScope,
  type ResolvedSelection,
  type ThemeIssue,
  type ThemeSelection,
} from "@/lib/brand/themes";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { BrandError, lockBrand } from "./brand";

/**
 * Draft, publish and revert for a brand's theme template (U14, ORD2-10). Guests read the live columns
 * only; every write here goes to the draft until `publishTheme`. Nothing runs on a guest page yet.
 */

/** "Kembalikan" is offered for 30 days after a template was applied. */
export const REVERT_DAYS = 30;
const DAY_MS = 86_400_000;

type Locked = Awaited<ReturnType<typeof lockBrand>>;

/** What is stored in `theme_draft` and `theme_previous`. `baseVersion` ties a draft to the brand it was made from. */
interface StoredSelection extends ThemeSelection {
  templateVersion: number;
  baseVersion: number;
}

export interface ThemeEditorState {
  version: number;
  live: ThemeSelection;
  draft: ThemeSelection | null;
  resolvedLive: ResolvedSelection;
  resolvedDraft: ResolvedSelection | null;
  /** The template has a newer version than the one applied: offer "Perbarui". */
  updateAvailable: boolean;
  canRevertUntil: Date | null;
}

export type ThemeResult = { ok: true; issues: ThemeIssue[] } | { ok: false; issues: ThemeIssue[] };

const hexColors = (c: unknown): BrandColors | null => {
  if (typeof c !== "object" || c === null) return null;
  const { primary, secondary, accent } = c as Record<string, unknown>;
  const [p, s, a] = [primary, secondary, accent].map((v) => (typeof v === "string" ? normalizeHex(v) : null));
  return p && s && a ? { primary: p, secondary: s, accent: a } : null;
};

/** A stored selection read back from JSON; null when it is not a usable one (a row edited outside the app). */
function parseStored(raw: unknown): StoredSelection | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const colors = hexColors(r.colors);
  if (!colors || typeof r.displayFont !== "string" || !isDisplayFont(r.displayFont) || typeof r.templateKey !== "string") return null;
  return {
    templateKey: getTemplate(r.templateKey).key,
    colors,
    displayFont: r.displayFont,
    overrides: sanitizeOverrides(r.overrides),
    templateVersion: Number.isInteger(r.templateVersion) ? (r.templateVersion as number) : 1,
    baseVersion: Number.isInteger(r.baseVersion) ? (r.baseVersion as number) : -1,
  };
}

function liveOf(row: Locked): ThemeSelection & { templateVersion: number } {
  return {
    templateKey: getTemplate(row.theme_key).key,
    colors: { primary: row.primary_color, secondary: row.secondary_color, accent: row.accent_color },
    displayFont: isDisplayFont(row.display_font) ? row.display_font : "classic",
    overrides: sanitizeOverrides(row.theme_overrides),
    templateVersion: row.theme_template_version,
  };
}

const plain = (s: ThemeSelection): ThemeSelection => ({ templateKey: s.templateKey, colors: s.colors, displayFont: s.displayFont, overrides: s.overrides });

async function readRow(db: Kysely<DB> | Transaction<DB>, merchantId: string, brandId: string | null) {
  if (brandId === null) return db.selectFrom("merchant_brand").selectAll().where("merchant_id", "=", merchantId).executeTakeFirst();
  return db.selectFrom("brands").selectAll().where("id", "=", brandId).where("merchant_id", "=", merchantId).executeTakeFirst();
}

/** The editor's state. A main brand never saved has no row, so it reads as the default `kustom` at version 0. */
export async function getThemeEditor(db: Kysely<DB>, actor: Actor, brandId: string | null, now = new Date()): Promise<ThemeEditorState | null> {
  const row = await readRow(db, actor.merchantId, brandId);
  if (!row) return null;
  const live = liveOf(row as Locked);
  const draft = parseStored(row.theme_draft);
  const previousAt = row.theme_previous_at ? new Date(row.theme_previous_at) : null;
  const canRevert = previousAt !== null && now.getTime() - previousAt.getTime() < REVERT_DAYS * DAY_MS && parseStored(row.theme_previous) !== null;
  return {
    version: row.version,
    live: plain(live),
    draft: draft && plain(draft),
    resolvedLive: resolveThemeSelection(live),
    resolvedDraft: draft && resolveThemeSelection(draft),
    updateAvailable: live.templateKey !== "kustom" && live.templateVersion < getTemplate(live.templateKey).version,
    canRevertUntil: canRevert && previousAt ? new Date(previousAt.getTime() + REVERT_DAYS * DAY_MS) : null,
  };
}

/**
 * A brand never saved wears the colours from older settings; a theme would replace them with defaults, so
 * the merchant saves the Brand page first (D9).
 */
async function lockSaved(trx: Transaction<DB>, actor: Actor, brandId: string | null, expectedVersion: number) {
  const row = await lockBrand(trx, actor, brandId);
  if (row.version === 0) throw new BrandError("Simpan brand dulu di halaman Brand sebelum memilih template.");
  if (row.version !== expectedVersion) throw new BrandError("Brand baru saja diubah orang lain. Muat ulang halaman untuk melihat perubahannya.");
  return row;
}

async function writeRow(trx: Transaction<DB>, actor: Actor, brandId: string | null, values: Record<string, unknown>) {
  const set = { ...values, updated_at: new Date() };
  if (brandId === null) await trx.updateTable("merchant_brand").set(set).where("merchant_id", "=", actor.merchantId).execute();
  else await trx.updateTable("brands").set(set).where("id", "=", brandId).where("merchant_id", "=", actor.merchantId).execute();
}

const toStored = (s: ThemeSelection, templateVersion: number, baseVersion: number): StoredSelection => ({ ...plain(s), templateVersion, baseVersion });

/** Drops a revert copy older than 30 days, on any write; no scheduled job needed. */
const expiredPrevious = (row: Locked, now: Date) =>
  row.theme_previous_at !== null && now.getTime() - new Date(row.theme_previous_at).getTime() >= REVERT_DAYS * DAY_MS
    ? { theme_previous: null, theme_previous_at: null }
    : {};

/**
 * Saves the draft. A structure change after choosing a template moves it to `kustom`. A colour no text
 * can be read on is refused with the issues (each with a suggestion); anything else is adjusted at render.
 */
export async function saveThemeDraft(
  db: Kysely<DB>,
  actor: Actor,
  brandId: string | null,
  selection: ThemeSelection,
  expectedVersion: number,
  now = new Date(),
): Promise<ThemeResult> {
  const next = normalizeSelection(selection);
  const verdict = validateTheme(next);
  if (!verdict.ok) return { ok: false, issues: verdict.issues };
  await db.transaction().execute(async (trx) => {
    const row = await lockSaved(trx, actor, brandId, expectedVersion);
    await writeRow(trx, actor, brandId, {
      theme_draft: JSON.stringify(toStored(next, getTemplate(next.templateKey).version, row.version)),
      ...expiredPrevious(row, now),
    });
  });
  return { ok: true, issues: verdict.issues };
}

/** Puts a template in the draft and keeps a copy of the live state for "Kembalikan". Nothing goes live. */
export async function applyTemplate(
  db: Kysely<DB>,
  actor: Actor,
  brandId: string | null,
  templateKey: string,
  scope: ApplyScope,
  expectedVersion: number,
  now = new Date(),
): Promise<ThemeResult> {
  if (!THEME_TEMPLATES.some((t) => t.key === templateKey)) throw new BrandError("Template tidak ditemukan.");
  return db.transaction().execute(async (trx) => {
    const row = await lockSaved(trx, actor, brandId, expectedVersion);
    const live = liveOf(row);
    const next = applyTemplateToSelection(live, templateKey, scope);
    const verdict = validateTheme(next);
    if (!verdict.ok) return { ok: false as const, issues: verdict.issues };
    await writeRow(trx, actor, brandId, {
      theme_draft: JSON.stringify(toStored(next, getTemplate(templateKey).version, row.version)),
      theme_previous: JSON.stringify(toStored(live, live.templateVersion, row.version)),
      theme_previous_at: now,
    });
    return { ok: true as const, issues: verdict.issues };
  });
}

/** "Kembalikan": the state before the last template was applied becomes the draft, within 30 days. */
export async function revertTheme(db: Kysely<DB>, actor: Actor, brandId: string | null, expectedVersion: number, now = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const row = await lockSaved(trx, actor, brandId, expectedVersion);
    const previous = parseStored(row.theme_previous);
    const fresh = row.theme_previous_at !== null && now.getTime() - new Date(row.theme_previous_at).getTime() < REVERT_DAYS * DAY_MS;
    if (!previous || !fresh) throw new BrandError("Tidak ada tampilan sebelumnya yang bisa dikembalikan.");
    await writeRow(trx, actor, brandId, { theme_draft: JSON.stringify(toStored(previous, previous.templateVersion, row.version)) });
  });
}

export async function discardThemeDraft(db: Kysely<DB>, actor: Actor, brandId: string | null): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const row = await lockBrand(trx, actor, brandId);
    if (row.version === 0) return;
    await writeRow(trx, actor, brandId, { theme_draft: null });
  });
}

/**
 * Makes the draft live in one transaction: template, colours, font and overrides, a new version, an
 * audit row. A draft made from an older version of the brand is refused, so it cannot undo a colour
 * saved since. Returns the new version.
 */
export async function publishTheme(db: Kysely<DB>, actor: Actor, brandId: string | null, expectedVersion: number): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const row = await lockSaved(trx, actor, brandId, expectedVersion);
    const draft = parseStored(row.theme_draft);
    if (!draft) throw new BrandError("Tidak ada draf tema untuk diterbitkan.");
    if (draft.baseVersion !== row.version) throw new BrandError("Brand berubah sejak draf ini dibuat. Terapkan template lagi.");
    if (!validateTheme(draft).ok) throw new BrandError("Warna di draf ini tidak bisa dibaca di atas teks. Ubah warnanya lalu terbitkan lagi.");
    const old = { theme_key: row.theme_key, theme_overrides: row.theme_overrides, primary_color: row.primary_color, secondary_color: row.secondary_color, accent_color: row.accent_color, display_font: row.display_font };
    const values = {
      theme_key: draft.templateKey,
      theme_template_version: draft.templateVersion,
      theme_overrides: JSON.stringify(draft.overrides ?? {}),
      primary_color: draft.colors.primary,
      secondary_color: draft.colors.secondary,
      accent_color: draft.colors.accent,
      display_font: draft.displayFont,
    };
    const version = row.version + 1;
    await writeRow(trx, actor, brandId, { ...values, theme_draft: null, version });
    await audit(trx, actor, brandId === null ? "merchant_brand" : "brands", brandId ?? actor.merchantId, old, { ...values, theme_overrides: draft.overrides });
    return version;
  });
}
