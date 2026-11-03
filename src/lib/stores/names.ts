/**
 * Store names for pickers and lists (#416): a name two stores share gets its code after it, so staff can tell
 * "Kemang (KEMANG)" from "Kemang (KEMANG-2)". Stores with a name of their own keep it plain.
 */
export function distinctStoreNames<T extends { id: string; name: string; code: string }>(stores: readonly T[]): Map<string, string> {
  const count = new Map<string, number>();
  for (const s of stores) count.set(s.name, (count.get(s.name) ?? 0) + 1);
  return new Map(stores.map((s) => [s.id, (count.get(s.name) ?? 0) > 1 ? `${s.name} (${s.code})` : s.name]));
}
