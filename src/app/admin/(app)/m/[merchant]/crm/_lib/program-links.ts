/**
 * "Ubah di Poin & hadiah" on the promo screen opens Batas promo. A Next.js link moves pages without a
 * full load, so the browser never opens a closed <details> for the #promo-cap hash (QA smoke of #511).
 * The page opens "Pengaturan lanjutan" itself when the link asks for it.
 */
export const ADVANCED_PARAM = "lanjutan";

export function promoCapHref(programHref: string): string {
  return `${programHref}?${ADVANCED_PARAM}=1#promo-cap`;
}

export function advancedOpen(searchParams: Record<string, string | string[] | undefined>): boolean {
  const value = searchParams[ADVANCED_PARAM];
  return (Array.isArray(value) ? value[0] : value) === "1";
}
