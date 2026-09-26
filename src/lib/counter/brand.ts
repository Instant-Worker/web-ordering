/*
 * The merchant's brand on Counter. Servana Studio sends it in the `brand` field of `GET sync/pull`
 * (ADR-023): the name, logos and a palette already worked out for contrast. Counter reads only what it
 * shows, accepts nothing but plain hex colours and https or same-origin image URLs, so a bad value
 * cannot inject CSS or load from elsewhere, and keeps its own defaults for anything missing.
 */

export interface CounterBrand {
  name: string | null;
  /** Square mark for the navigation rail, else the logo. */
  markUrl: string | null;
  colors: {
    primary: string | null;
    primaryStrong: string | null;
    primaryText: string | null;
    onPrimary: string | null;
    accent: string | null;
  };
}

const HEX = /^#[0-9a-f]{6}$/i;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function hex(value: unknown): string | null {
  return typeof value === "string" && HEX.test(value) ? value.toLowerCase() : null;
}

function imageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return /^https:\/\/[^\s"'()]+$/.test(value) || /^\/(?!\/)[^\s"'()]*$/.test(value) ? value : null;
}

export function readBrand(raw: unknown): CounterBrand {
  const brand = record(raw);
  const palette = record(brand.palette);
  const name = typeof brand.name === "string" && brand.name.trim() ? brand.name.trim().slice(0, 80) : null;
  return {
    name,
    markUrl: imageUrl(brand.markUrl) ?? imageUrl(brand.logoUrl),
    colors: {
      primary: hex(palette.primary),
      primaryStrong: hex(palette.primaryStrong),
      primaryText: hex(palette.primaryText),
      onPrimary: hex(palette.onPrimary),
      accent: hex(palette.accent),
    },
  };
}

/** CSS custom properties for the `.counter` root; only the colours the merchant set. */
export function brandVars(brand: CounterBrand): Record<string, string> {
  const { primary, primaryStrong, primaryText, onPrimary, accent } = brand.colors;
  const vars: Record<string, string> = {};
  // The brand fill and its text colour go together, or the default pair stays.
  if (primary && onPrimary) {
    vars["--c-brand"] = primary;
    vars["--c-on-brand"] = onPrimary;
    if (primaryStrong) vars["--c-brand-strong"] = primaryStrong;
    if (primaryText) vars["--c-brand-text"] = primaryText;
  }
  if (accent) vars["--c-accent"] = accent;
  return vars;
}
