/**
 * Turns a merchant's three brand colours into the palette every surface uses (ADR-023).
 * Pure and client-safe, so Studio's live preview computes exactly what the server renders.
 */

export interface BrandColors {
  primary: string;
  secondary: string;
  accent: string;
}

export interface BrandPalette {
  /** The colour as the merchant chose it, for large fills and decoration. */
  primary: string;
  /** The primary at a shade white text and small text on white both read at WCAG AA (4.5:1). */
  primaryText: string;
  primaryStrong: string;
  primarySoft: string;
  /** Text colour on `primary`. */
  onPrimary: string;
  secondary: string;
  onSecondary: string;
  accent: string;
  onAccent: string;
  /** True when `primaryText` had to be darkened from what the merchant chose. */
  primaryAdjusted: boolean;
  /** Dark surfaces (the kitchen screen): never the stored colours themselves, only shades derived from them. */
  darkBg: string;
  darkCard: string;
  darkLine: string;
  onDark: string;
  /** The primary lightened until it reads at 7:1 on `darkBg` and `darkCard`. */
  primaryOnDark: string;
  /** Secondary text on the dark surfaces, 7:1 on `darkBg` and `darkCard`. */
  mutedOnDark: string;
}

export const DEFAULT_BRAND_COLORS: BrandColors = { primary: "#2f5d50", secondary: "#211c18", accent: "#d89245" };

const HEX = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i;
const WHITE = "#ffffff";
const DARK = "#1b1a18";
export const AA_TEXT = 4.5;

/** Lower-case `#rrggbb`, or null when the input is not a hex colour. Accepts `abc` and `#abc`. */
export function normalizeHex(input: string): string | null {
  const match = HEX.exec(input.trim());
  if (!match) return null;
  const hex = match[1].toLowerCase();
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex}`;
}

function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG 2.x relative luminance. */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** `amount` of `b` mixed into `a`, in sRGB like CSS `color-mix(in srgb, …)`. */
export function mix(a: string, b: string, amount: number): string {
  const [ca, cb] = [rgb(a), rgb(b)];
  return toHex([0, 1, 2].map((i) => ca[i] + (cb[i] - ca[i]) * amount) as [number, number, number]);
}

/** White or near-black, whichever reads better on `background`. */
export function textOn(background: string): string {
  return contrast(background, WHITE) >= contrast(background, DARK) ? WHITE : DARK;
}

/** The lightest shade of `color`, mixed toward black, that reaches `ratio` against `background`. */
export function readableOn(color: string, background: string, ratio = AA_TEXT): string {
  if (contrast(color, background) >= ratio) return color;
  for (let step = 1; step <= 20; step++) {
    const shade = mix(color, "#000000", step * 0.05);
    if (contrast(shade, background) >= ratio) return shade;
  }
  return "#000000";
}

export const AAA_TEXT = 7;
const ON_DARK = "#f6f3ec";
/** A secondary colour darker than this is the dark surface itself. */
const DARK_SECONDARY_LUMINANCE = 0.06;
/** A primary lighter than this tints the dark card less. */
const BRIGHT_PRIMARY_LUMINANCE = 0.5;

/** The first step of `color` toward `toward` that reaches `ratio` on every surface in `on`. */
function lightenOn(color: string, toward: string, on: string[], ratio: number): string {
  const ok = (c: string) => on.every((surface) => contrast(c, surface) >= ratio);
  if (ok(color)) return color;
  for (let step = 1; step <= 20; step++) {
    const shade = mix(color, toward, step * 0.05);
    if (ok(shade)) return shade;
  }
  return toward;
}

/**
 * The derived shades for dark surfaces. The merchant's colours are never rejected or rewritten: a
 * dark secondary becomes the background, otherwise the primary mixed 82% toward black does; the card
 * and line are tints of that, and only the text shades are adjusted until they read at 7:1.
 */
export function darkSurfaces(primary: string, secondary: string) {
  const darkBg = luminance(secondary) < DARK_SECONDARY_LUMINANCE ? secondary : mix(primary, "#000000", 0.82);
  const darkCard = mix(darkBg, primary, luminance(primary) > BRIGHT_PRIMARY_LUMINANCE ? 0.14 : 0.22);
  const darkLine = mix(darkBg, WHITE, 0.18);
  const surfaces = [darkBg, darkCard];
  return {
    darkBg,
    darkCard,
    darkLine,
    onDark: ON_DARK,
    primaryOnDark: lightenOn(primary, WHITE, surfaces, AAA_TEXT),
    mutedOnDark: lightenOn(mix(ON_DARK, darkBg, 0.35), ON_DARK, surfaces, AAA_TEXT),
  };
}

export function brandPalette(colors: BrandColors): BrandPalette {
  const primary = normalizeHex(colors.primary) ?? DEFAULT_BRAND_COLORS.primary;
  const secondary = normalizeHex(colors.secondary) ?? DEFAULT_BRAND_COLORS.secondary;
  const accent = normalizeHex(colors.accent) ?? DEFAULT_BRAND_COLORS.accent;
  const primaryText = readableOn(primary, WHITE);
  return {
    primary,
    primaryText,
    primaryStrong: mix(primaryText, "#000000", 0.28),
    primarySoft: mix(primary, WHITE, 0.88),
    onPrimary: textOn(primary),
    secondary,
    onSecondary: textOn(secondary),
    accent,
    onAccent: textOn(accent),
    primaryAdjusted: primaryText !== primary,
    ...darkSurfaces(primary, secondary),
  };
}

/** The shared `--brand-*` contract every surface reads. */
export function brandCssVars(palette: BrandPalette): Record<string, string> {
  return {
    "--brand-primary": palette.primary,
    "--brand-primary-text": palette.primaryText,
    "--brand-primary-strong": palette.primaryStrong,
    "--brand-primary-soft": palette.primarySoft,
    "--brand-on-primary": palette.onPrimary,
    "--brand-secondary": palette.secondary,
    "--brand-on-secondary": palette.onSecondary,
    "--brand-accent": palette.accent,
    "--brand-on-accent": palette.onAccent,
    "--brand-dark-bg": palette.darkBg,
    "--brand-dark-card": palette.darkCard,
    "--brand-dark-line": palette.darkLine,
    "--brand-on-dark": palette.onDark,
    "--brand-primary-on-dark": palette.primaryOnDark,
    "--brand-muted-on-dark": palette.mutedOnDark,
  };
}

export const DISPLAY_FONTS = {
  classic: { label: "Klasik", sample: "Serif elegan", cssVar: "--font-brand-classic" },
  modern: { label: "Modern", sample: "Sans bersih", cssVar: "--font-ui" },
  warm: { label: "Hangat", sample: "Serif lembut", cssVar: "--font-brand-warm" },
  bold: { label: "Tegas", sample: "Sans tebal", cssVar: "--font-brand-bold" },
} as const;

export type DisplayFont = keyof typeof DISPLAY_FONTS;

export function isDisplayFont(value: string): value is DisplayFont {
  return Object.hasOwn(DISPLAY_FONTS, value);
}

/** Points the display font every surface uses at the merchant's choice. */
export function displayFontVar(font: DisplayFont): Record<string, string> {
  return { "--font-display": `var(${DISPLAY_FONTS[font].cssVar})` };
}
