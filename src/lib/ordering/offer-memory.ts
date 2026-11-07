/** What this tab remembers about the add-on offers of one visit (sessionStorage; gone when the tab closes). */
export const offerKey = (slug: string, name: "shown" | "declined" | "accepted" | "picked") => `servana.${slug}.offer.${name}`;

export function readOffers(key: string): string[] {
  try {
    const parsed = JSON.parse(window.sessionStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function writeOffers(key: string, values: string[]) {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(values));
  } catch {
    // Without storage the offer simply may repeat.
  }
}

/** The offers the guest took, sent with the order so the sale is credited to them. */
export function acceptedOffers(slug: string): string[] {
  return typeof window === "undefined" ? [] : readOffers(offerKey(slug, "accepted")).slice(-5);
}
