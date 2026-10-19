/** The query of Daftar pelanggan, as its links carry it. */
export interface CustomerListState {
  q?: string;
  tier?: string;
  sort?: string;
  filter?: string;
  page?: number;
}

/** A Daftar pelanggan link; defaults ("recent", "all", page 1) stay out of the address. */
export function customerListHref(base: string, state: CustomerListState): string {
  const next = new URLSearchParams();
  if (state.q) next.set("q", state.q);
  if (state.tier) next.set("tier", state.tier);
  if (state.sort && state.sort !== "recent") next.set("sort", state.sort);
  if (state.filter && state.filter !== "all") next.set("filter", state.filter);
  if (state.page && state.page > 1) next.set("page", String(state.page));
  const qs = next.toString();
  return qs ? `${base}?${qs}` : base;
}

/** A filter chip keeps the search; "Hapus pencarian" keeps the chip and drops the search (QA smoke of #511). */
export const filterHref = (base: string, q: string | undefined, filter: string) => customerListHref(base, { q, filter });
export const clearSearchHref = (base: string, filter: string) => customerListHref(base, { filter });
