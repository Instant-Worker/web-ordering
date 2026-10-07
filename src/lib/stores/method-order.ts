/**
 * Sorts payment-method codes by a store's order for one channel (#122). Listed codes come first, in
 * the listed order; a listed code that is not offered is skipped; codes the list does not name keep
 * their default order after the listed ones. Null or empty leaves the default order.
 */
export function applyMethodOrder(codes: readonly string[], order: readonly string[] | null | undefined): string[] {
  if (!order?.length) return [...codes];
  const offered = new Set(codes);
  const listed = [...new Set(order)].filter((code) => offered.has(code));
  const named = new Set(listed);
  return [...listed, ...codes.filter((code) => !named.has(code))];
}

/** One row of a store's own method list, in the store's list order. */
export interface StoreMethodRow {
  code: string;
  isEnabled: boolean;
  /** Null means every channel. */
  channels: readonly string[] | null;
}

/**
 * The methods a store offers guests on one channel, in the order checkout shows them: the store's own
 * list when it has one, else every method the merchant turned on (`merchantCodes`: switched on by the
 * merchant and active in the catalog, by code), then sorted by the channel's order. Pure, so Servana
 * Order's loader and Studio's order editor list the same methods.
 */
export function offeredMethodCodes(input: {
  storeRows: readonly StoreMethodRow[];
  merchantCodes: readonly string[];
  channel: string;
  order: readonly string[] | null | undefined;
}): string[] {
  const active = new Set(input.merchantCodes);
  const codes = input.storeRows.length
    ? input.storeRows.filter((row) => row.isEnabled && (!row.channels || row.channels.includes(input.channel))).map((row) => row.code)
    : input.merchantCodes;
  return applyMethodOrder(codes, input.order).filter((code) => active.has(code));
}

/**
 * Studio's order editor, when the page reloads while the merchant has moved rows without saving: the
 * fresh rows (names, methods added or gone) in the merchant's unsaved order, new methods last.
 */
export function keepLocalOrder<T extends { code: string }>(local: readonly { code: string }[], fresh: readonly T[]): T[] {
  const byCode = new Map(fresh.map((row) => [row.code, row]));
  return applyMethodOrder(
    fresh.map((row) => row.code),
    local.map((row) => row.code),
  ).map((code) => byCode.get(code)!);
}

export const sameMethodOrder = (a: readonly { code: string }[], b: readonly { code: string }[]) =>
  a.length === b.length && a.every((row, i) => row.code === b[i].code);
