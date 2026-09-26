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
