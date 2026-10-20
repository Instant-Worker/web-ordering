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

/**
 * "Unduh daftar (Excel/CSV)": the members export with the list's chip, search, level and sort, so the
 * file holds the rows on screen in the same order (review of #511). The list's sorts map to the
 * report's; "recent" is the report's default (last visit, newest first).
 */
const EXPORT_SORT: Record<string, string> = { spend: "spend", points: "points", new: "joined" };

export function customerExportHref(listBase: string, state: Omit<CustomerListState, "page">): string {
  const next = new URLSearchParams({ report: "members" });
  if (state.q) next.set("q", state.q);
  if (state.tier) next.set("tier", state.tier);
  if (state.filter && state.filter !== "all") next.set("filter", state.filter);
  const sort = state.sort ? EXPORT_SORT[state.sort] : undefined;
  if (sort) {
    next.set("sort", sort);
    next.set("dir", "desc");
  }
  return `${listBase.replace(/\/customers$/, "/reports/export")}?${next}`;
}
