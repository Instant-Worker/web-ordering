import type { MenuItem, MenuSnapshot } from "@/types/ordering";

/**
 * Sample answers for Kak Servi's web chat (ROB-03) until the model route exists (ROB-02): up to three
 * available dishes whose name shares a word with what the guest typed. The reply never carries a price
 * or a fact of its own; the dish cards read both from the menu.
 */
export function sampleMatches(menu: MenuSnapshot, text: string, limit = 3): MenuItem[] {
  const words = text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3);
  if (!words.length) return [];
  return menu.menuItems
    .filter((item) => item.available)
    .map((item) => {
      const name = item.name.toLocaleLowerCase();
      return { item, score: words.filter((word) => name.includes(word)).length };
    })
    .filter((match) => match.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((match) => match.item);
}
