import { resolveThemeSelection, themeCssVars } from "@/lib/brand/themes";
import type { Brand } from "./read";

/**
 * The `--theme-*` variables a brand's published template adds to its guest pages and to Studio's previews.
 * Empty for a brand never saved or still on `kustom`, so those keep exactly today's markup and styles.
 */
export function brandThemeVars(brand: Brand): Record<string, string> {
  if (!brand.stored || !brand.theme) return {};
  return themeCssVars(
    resolveThemeSelection({ templateKey: brand.theme.key, colors: brand.colors, displayFont: brand.displayFont, overrides: brand.theme.overrides }),
  );
}
