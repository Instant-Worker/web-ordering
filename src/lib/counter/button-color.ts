import { AA_TEXT, contrast, normalizeHex, textOn } from "@/lib/brand/palette";

/*
 * A dish's button colour on Servana Counter. The text colour is picked for the background (white or
 * near-black, the same pair the brand palette uses), and a colour that cannot reach WCAG AA (4.5:1)
 * with either is refused in Studio. Studio's preview and Counter's grid use this one rule.
 */

export interface ButtonColors {
  background: string;
  /** Text colour on `background`. */
  ink: string;
  /** Contrast of `ink` on `background`. */
  ratio: number;
  readable: boolean;
}

/** The background and its text colour, or null when the input is not a hex colour. */
export function buttonColors(input: string): ButtonColors | null {
  const background = normalizeHex(input);
  if (!background) return null;
  const ink = textOn(background);
  const ratio = contrast(background, ink);
  return { background, ink, ratio, readable: ratio >= AA_TEXT };
}

/** "4,4:1", rounded down so a colour just below the bar never reads as reaching it. */
export function formatRatio(ratio: number): string {
  return `${(Math.floor(ratio * 10) / 10).toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}:1`;
}
