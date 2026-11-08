/**
 * Theme templates and the contrast guard behind them (U14, ORD2-10, #1099).
 * Pure and client-safe, built on `palette.ts`. Nothing reads this yet: guest pages and Studio keep
 * their current look until a later unit wires it in, so a merchant that picks no template sees no change.
 *
 * A template sets structure (card layout, density, corner radius, header style, display font) and only
 * suggests the three colours. The merchant's colours win; whatever fails WCAG AA is adjusted and
 * reported, and only a colour that cannot be adjusted is replaced.
 */
import {
  AA_TEXT,
  type BrandColors,
  type BrandPalette,
  DEFAULT_BRAND_COLORS,
  type DisplayFont,
  brandPalette,
  contrast,
  mix,
  normalizeHex,
  readableOn,
  textOn,
} from "./palette";

export const CARD_LAYOUTS = ["daftar", "kisi", "foto-lebar"] as const;
export const DENSITIES = ["rapat", "biasa", "lega"] as const;
/** Confirmed by design (ROB U14, 8 Nov 2026). Change the list here and nowhere else. */
export const HEADER_STYLES = ["kompak", "sampul", "tengah"] as const;

export type CardLayout = (typeof CARD_LAYOUTS)[number];
export type Density = (typeof DENSITIES)[number];
export type HeaderStyle = (typeof HEADER_STYLES)[number];

export const RADIUS_MIN = 4;
export const RADIUS_MAX = 16;
/** WCAG 1.4.11: non-text contrast for graphics such as an accent line or icon. */
export const AA_GRAPHIC = 3;

export interface ThemeStructure {
  cardLayout: CardLayout;
  density: Density;
  /** Card corner radius in px, 4 to 16. */
  radius: number;
  headerStyle: HeaderStyle;
}

/** Exact numbers a template brings that a merchant does not change one by one (ROB U14). All sizes in px. */
export interface ThemeDetail {
  buttonRadius: number;
  chipRadius: number;
  /** Space between cards. */
  gap: number;
  /** Dish photo on a card: a square of `size`, or full width at height `size`. */
  photo: { shape: "persegi" | "lebar"; size: number; radius?: number };
  coverHeight: number;
  /** `terang`: light header; `gelap`: header in the merchant's second colour. */
  headerTone: "terang" | "gelap";
}

export interface ThemeTemplate {
  key: string;
  label: string;
  /** Raised when the template's values change; a merchant is offered "Perbarui", nothing moves by itself. */
  version: number;
  structure: ThemeStructure;
  /** Absent for `kustom`, which keeps today's look. */
  detail?: ThemeDetail;
  /** Copied into the brand's own font when the template is applied; the resolver reads the brand's. */
  displayFont: DisplayFont;
  suggestedColors: BrandColors;
}

/**
 * `kustom` is no template: the look every merchant has today. The other values are the ROB U14 numbers
 * (design, 8 Nov 2026). The colours are suggestions; the accent is only a label background or
 * highlight, and where it must read as text or a control line `checkColors` derives a darker variant.
 */
export const THEME_TEMPLATES: readonly ThemeTemplate[] = [
  {
    key: "kustom",
    label: "Kustom",
    version: 1,
    structure: { cardLayout: "daftar", density: "biasa", radius: 12, headerStyle: "kompak" },
    displayFont: "classic",
    suggestedColors: DEFAULT_BRAND_COLORS,
  },
  {
    key: "kafe",
    label: "Kafe & kopi",
    version: 1,
    structure: { cardLayout: "daftar", density: "biasa", radius: 16, headerStyle: "sampul" },
    detail: { buttonRadius: 22, chipRadius: 22, gap: 14, photo: { shape: "persegi", size: 84, radius: 12 }, coverHeight: 150, headerTone: "terang" },
    displayFont: "warm",
    suggestedColors: { primary: "#2f5d50", secondary: "#211c18", accent: "#d89245" },
  },
  {
    key: "warung",
    label: "Warung & rumah makan",
    version: 1,
    structure: { cardLayout: "kisi", density: "rapat", radius: 8, headerStyle: "sampul" },
    detail: { buttonRadius: 14, chipRadius: 16, gap: 10, photo: { shape: "lebar", size: 92 }, coverHeight: 110, headerTone: "terang" },
    displayFont: "bold",
    suggestedColors: { primary: "#b3361c", secondary: "#2b1a12", accent: "#e8a317" },
  },
  {
    key: "restoran",
    label: "Restoran",
    version: 1,
    structure: { cardLayout: "foto-lebar", density: "lega", radius: 4, headerStyle: "sampul" },
    detail: { buttonRadius: 10, chipRadius: 12, gap: 14, photo: { shape: "lebar", size: 150 }, coverHeight: 150, headerTone: "gelap" },
    displayFont: "classic",
    suggestedColors: { primary: "#5a1f2b", secondary: "#1c1917", accent: "#c9a24d" },
  },
];

const KUSTOM = THEME_TEMPLATES[0];

/** An unknown key (a row edited outside the app) is `kustom`. */
export function getTemplate(key: string): ThemeTemplate {
  return THEME_TEMPLATES.find((t) => t.key === key) ?? KUSTOM;
}

/**
 * The guest surfaces colours sit on. Fixed in code (`defaultTheme` in `server/order/menu.ts`; a test
 * keeps the two equal), not a merchant choice.
 */
export const GUEST_SURFACES = { canvas: "#ebe7e1", surface: "#fffdf8" } as const;
const SURFACES: readonly string[] = [GUEST_SURFACES.canvas, GUEST_SURFACES.surface];

export interface ThemeIssue {
  token: "primaryText" | "accent" | "onPrimary" | "onSecondary";
  against: string;
  ratio: number;
  need: number;
  /**
   * `adjusted`: text and controls use a corrected shade. `warning`: no text reads on this colour, so
   * buttons and chips use a nearby shade; the colour is saved as chosen and stays on decoration.
   */
  severity: "adjusted" | "warning";
  /** For a warning: the nearest colour text reads on, offered as "Pakai warna ini". */
  suggestion?: string | null;
}

const FILL_TEXT = { primary: "onPrimary", secondary: "onSecondary" } as const;

/** Text colour on a fill reaches AA only when white or near-black does; mid greys fail both. */
function textReads(fill: string): boolean {
  return contrast(textOn(fill), fill) >= AA_TEXT;
}

/**
 * The nearest colour to `color` where text reads on it at AA (lightness moved toward black or white
 * in small steps, hue kept). `null` when nothing within reach passes. Deterministic.
 */
export function suggestPassingColor(color: string): string | null {
  const from = normalizeHex(color);
  if (!from) return null;
  if (textReads(from)) return from;
  for (let step = 1; step <= 40; step++) {
    for (const end of ["#000000", "#ffffff"]) {
      const candidate = mix(from, end, step * 0.025);
      if (textReads(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * The accent, darkened until it reads as a graphic (3:1) on both guest surfaces. At that depth neither
 * white nor dark text reaches AA, so it goes on to where white does; the accent never blocks.
 */
function graphicShade(color: string): string {
  return readableOn(SURFACES.reduce((c, surface) => readableOn(c, surface, AA_GRAPHIC), color), "#ffffff");
}

function worst(color: string): { against: string; ratio: number } {
  const [a, b] = SURFACES.map((s) => ({ against: s, ratio: contrast(color, s) }));
  return a.ratio <= b.ratio ? a : b;
}

/**
 * The shades that pass where a colour must be read. The merchant's colour is never changed: decoration
 * keeps it, text and controls (buttons, links, focus) use these.
 */
export interface ContrastVariants {
  /** Small coloured text and links on the page and on cards (4.5:1). */
  primaryText: string;
  /** The accent as a line, icon or focus ring (3:1), deep enough that white text reads on it. */
  accent: string;
  onAccent: string;
  /** Fills of buttons and chips: the colour itself, or the nearest shade text reads on when it has none. */
  primary: string;
  onPrimary: string;
  secondary: string;
  onSecondary: string;
}

/** The palette as the merchant chose it, the contrast variants beside it, and what differs. Never throws. */
export function checkColors(colors: BrandColors): { palette: BrandPalette; contrast: ContrastVariants; issues: ThemeIssue[] } {
  const palette = brandPalette(colors);
  const issues: ThemeIssue[] = [];

  // Small coloured text must read on the page and on cards, not only on white.
  let primaryText = palette.primaryText;
  for (const surface of SURFACES) primaryText = readableOn(primaryText, surface);
  const w = worst(palette.primary);
  if (w.ratio < AA_TEXT) issues.push({ token: "primaryText", ...w, need: AA_TEXT, severity: "adjusted" });

  const accent = graphicShade(palette.accent);
  if (accent !== palette.accent) issues.push({ token: "accent", ...worst(palette.accent), need: AA_GRAPHIC, severity: "adjusted" });

  const fills = { primary: palette.primary, secondary: palette.secondary };
  for (const token of ["primary", "secondary"] as const) {
    const fill = palette[token];
    if (!textReads(fill)) {
      const suggestion = suggestPassingColor(fill);
      issues.push({ token: FILL_TEXT[token], against: fill, ratio: contrast(textOn(fill), fill), need: AA_TEXT, severity: "warning", suggestion });
      fills[token] = suggestion ?? fill;
    }
  }
  return {
    palette,
    contrast: {
      primaryText,
      accent,
      onAccent: textOn(accent),
      primary: fills.primary,
      onPrimary: textOn(fills.primary),
      secondary: fills.secondary,
      onSecondary: textOn(fills.secondary),
    },
    issues,
  };
}

export interface ThemeOverrides {
  cardLayout?: CardLayout;
  density?: Density;
  radius?: number;
  headerStyle?: HeaderStyle;
}

/** Keeps only valid structure tokens from untrusted JSON: unknown keys and values are dropped, radius is clamped. */
export function sanitizeOverrides(raw: unknown): ThemeOverrides {
  if (typeof raw !== "object" || raw === null) return {};
  const input = raw as Record<string, unknown>;
  const out: ThemeOverrides = {};
  if (CARD_LAYOUTS.includes(input.cardLayout as CardLayout)) out.cardLayout = input.cardLayout as CardLayout;
  if (DENSITIES.includes(input.density as Density)) out.density = input.density as Density;
  if (HEADER_STYLES.includes(input.headerStyle as HeaderStyle)) out.headerStyle = input.headerStyle as HeaderStyle;
  if (typeof input.radius === "number" && Number.isFinite(input.radius)) {
    out.radius = Math.min(RADIUS_MAX, Math.max(RADIUS_MIN, Math.round(input.radius)));
  }
  return out;
}

export interface ThemeSelection {
  templateKey: string;
  colors: BrandColors;
  displayFont: DisplayFont;
  overrides?: unknown;
}

/** A store's own layer; empty until per-branch colours are built (plan unit 7), but the order is fixed now. */
export interface StoreThemeOverrides {
  colors?: Partial<BrandColors>;
  overrides?: unknown;
}

export interface ResolvedSelection {
  templateKey: string;
  structure: ThemeStructure;
  displayFont: DisplayFont;
  colors: BrandColors;
  /** As the merchant chose it, for decoration. */
  palette: BrandPalette;
  /** Adjusted shades for text and controls. */
  contrast: ContrastVariants;
  issues: ThemeIssue[];
  /** A value that was not a hex colour (a row edited outside the app) was replaced by the template's suggestion. */
  fellBack: boolean;
}

/**
 * Template, then the merchant's brand, then the store, each layer over the one before. The merchant's
 * colours always win and are kept as chosen; contrast is met by the derived `contrast` variants, which
 * text and controls use. Only a value that is not a colour at all falls back to the template's.
 */
export function resolveThemeSelection(selection: ThemeSelection, store: StoreThemeOverrides = {}): ResolvedSelection {
  const template = getTemplate(selection.templateKey);
  const structure: ThemeStructure = {
    ...template.structure,
    ...sanitizeOverrides(selection.overrides),
    ...sanitizeOverrides(store.overrides),
  };
  const wanted = { ...selection.colors, ...store.colors };
  const colors = { ...DEFAULT_BRAND_COLORS };
  let fellBack = false;
  for (const token of ["primary", "secondary", "accent"] as const) {
    const chosen = normalizeHex(wanted[token]);
    if (chosen === null) fellBack = true;
    colors[token] = chosen ?? template.suggestedColors[token];
  }
  const { palette, contrast, issues } = checkColors(colors);
  return { templateKey: template.key, structure, displayFont: selection.displayFont, colors, palette, contrast, issues, fellBack };
}

/** "Terapkan" dialog choice: the default leaves the merchant's colours alone. */
export type ApplyScope = "struktur-font" | "struktur-font-warna";

/**
 * The selection after a template is applied: its structure and font, and its suggested colours only when
 * the merchant asked for them. Earlier structure changes are dropped; the merchant's colours are not.
 */
export function applyTemplateToSelection(selection: ThemeSelection, templateKey: string, scope: ApplyScope): ThemeSelection {
  const template = getTemplate(templateKey);
  return {
    templateKey: template.key,
    colors: scope === "struktur-font-warna" ? { ...template.suggestedColors } : selection.colors,
    displayFont: template.displayFont,
    overrides: {},
  };
}

/**
 * A merchant who changes a structure token after choosing a template is on `kustom`, starting from the
 * values it had. Overrides equal to the template's own are dropped, so choosing the template's value
 * back is no change.
 */
export function normalizeSelection(selection: ThemeSelection): ThemeSelection {
  const template = getTemplate(selection.templateKey);
  const overrides = sanitizeOverrides(selection.overrides);
  const differing = (Object.keys(overrides) as (keyof ThemeOverrides)[]).filter((k) => overrides[k] !== template.structure[k]);
  if (differing.length === 0) return { ...selection, templateKey: template.key, overrides: {} };
  if (template.key === "kustom") return { ...selection, overrides: Object.fromEntries(differing.map((k) => [k, overrides[k]])) };
  return { ...selection, templateKey: "kustom", overrides: { ...template.structure, ...overrides } };
}

export interface ApplyPreview {
  before: ResolvedSelection;
  after: ResolvedSelection;
  selection: ThemeSelection;
  /** The guest would see something different: structure, font, a colour, or a contrast variant. */
  changed: boolean;
}

/**
 * The "before and after" a merchant sees before a template is applied, and the reason for the note in
 * Studio: nothing is applied or saved here. Computed with the same resolver the guest page will use.
 */
export function previewApply(selection: ThemeSelection, templateKey: string, scope: ApplyScope): ApplyPreview {
  const next = applyTemplateToSelection(selection, templateKey, scope);
  const before = resolveThemeSelection(selection);
  const after = resolveThemeSelection(next);
  const look = (r: ResolvedSelection) => JSON.stringify([r.structure, r.displayFont, r.colors, r.contrast]);
  return { before, after, selection: next, changed: look(before) !== look(after) };
}

const PAD_Y = { rapat: [10, 22, 8], biasa: [16, 26, 10], lega: [22, 30, 14] } as const satisfies Record<Density, readonly number[]>;

/**
 * The `--theme-*` variables Servana Order reads for a brand's template (U14). Every one has a fallback in
 * `globals.css` equal to today's value, and a brand on `kustom` with no changes gets none, so a merchant
 * that picked nothing sees no difference. The merchant's colours are not here: they travel as `--brand-*`.
 */
export function themeCssVars(resolved: ResolvedSelection): Record<string, string> {
  const base = THEME_TEMPLATES[0];
  const { structure } = resolved;
  if (resolved.templateKey === "kustom" && (Object.keys(structure) as (keyof ThemeStructure)[]).every((k) => structure[k] === base.structure[k])) return {};
  const detail = getTemplate(resolved.templateKey).detail;
  const [padY, padBottom, cardPadY] = PAD_Y[structure.density];
  const px = (n: number) => `${n}px`;
  const vars: Record<string, string> = { "--theme-radius": px(structure.radius) };
  if (detail) {
    vars["--theme-button-radius"] = px(detail.buttonRadius);
    vars["--theme-gap"] = px(detail.gap);
    vars["--theme-cover-h"] = px(detail.coverHeight);
  }
  if (structure.cardLayout === "daftar") {
    const square = detail?.photo.shape === "persegi" ? detail.photo : null;
    vars["--theme-row-pad"] = `${px(padY)} 0`;
    vars["--theme-row-pad-bottom"] = px(padBottom);
    if (square) {
      Object.assign(vars, {
        "--theme-open-cols": `1fr ${px(square.size)}`,
        "--theme-photo-w": px(square.size),
        "--theme-photo-h": px(square.size),
        "--theme-photo-radius": px(square.radius ?? 16),
        "--theme-action-top": px(square.size - 6),
      });
    }
    return vars;
  }
  // Cards: one column (foto-lebar) or two (kisi), the photo on top and the add control below it.
  const wide = detail?.photo.shape === "lebar" ? detail.photo.size : structure.cardLayout === "kisi" ? 96 : 150;
  return Object.assign(vars, {
    "--theme-list-cols": structure.cardLayout === "kisi" ? "repeat(2, minmax(0, 1fr))" : "minmax(0, 1fr)",
    "--theme-open-cols": "minmax(0, 1fr)",
    "--theme-row-rule": "0",
    "--theme-card-shadow": "inset 0 0 0 1px #eee7e0",
    "--theme-card-pad": `0 ${px(10)} ${px(cardPadY)}`,
    "--theme-row-pad": `${px(cardPadY)} 0 0`,
    "--theme-row-pad-bottom": "0",
    "--theme-mark-left": "0",
    "--theme-photo-order": "-1",
    "--theme-photo-w": "100%",
    "--theme-photo-h": px(wide),
    "--theme-photo-radius": px(Math.max(structure.radius - 2, 4)),
    "--theme-action-pos": "static",
    "--theme-action-justify": "flex-end",
    "--theme-action-w": "auto",
    "--theme-action-pad": `${px(cardPadY)} 0 0`,
  });
}
