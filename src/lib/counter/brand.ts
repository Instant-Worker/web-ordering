/*
 * The merchant's brand on Counter. Servana Studio sends it in the `brand` field of `GET sync/pull`
 * (ADR-023): the name, logos and a palette already worked out for contrast. Counter reads only what it
 * shows, accepts nothing but plain hex colours and https or same-origin image URLs, so a bad value
 * cannot inject CSS or load from elsewhere, and keeps its own defaults for anything missing.
 */

import { AA_TEXT, contrast, readableOn } from "@/lib/brand/palette";

/** The surfaces the brand colours sit on in counter.css: the card, and the ink of the dark rail. */
const SURFACE = "#ffffff";
const INK = "#1f1b17";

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

/**
 * CSS custom properties for the `.counter` root; only the colours the merchant set, and only as far as
 * they stay readable (KSR-01, WCAG AA 4.5:1). Studio already works the palette out for contrast, but
 * Counter checks again, because an old snapshot or a hand-edited palette must never leave a button, a link
 * or a badge unreadable on a till: a pair that fails is dropped (the default stays) or, for the shades of
 * one colour, darkened until it reads. Status colours (late, error, success) are never brand colours.
 */
export function brandVars(brand: CounterBrand): Record<string, string> {
  const { primary, primaryStrong, primaryText, onPrimary, accent } = brand.colors;
  const vars: Record<string, string> = {};
  // The brand fill and its text colour go together, or the default pair stays.
  if (primary && onPrimary && contrast(primary, onPrimary) >= AA_TEXT) {
    vars["--c-brand"] = primary;
    vars["--c-on-brand"] = onPrimary;
    // Hover and pressed shade, under the same text colour.
    vars["--c-brand-strong"] = primaryStrong && contrast(primaryStrong, onPrimary) >= AA_TEXT ? primaryStrong : primary;
    // Brand-coloured text and links on white.
    vars["--c-brand-text"] = primaryText && contrast(primaryText, SURFACE) >= AA_TEXT ? primaryText : readableOn(primary, SURFACE);
  }
  // The accent carries the dark ink (badges), so it must read under it.
  if (accent && contrast(accent, INK) >= AA_TEXT) vars["--c-accent"] = accent;
  return vars;
}
