/**
 * The pay sheet's warning for a guest order that waited for its payment at the counter while its stock
 * ran out (#442, PM): it never blocks the payment, it tells the cashier to offer a swap or take the item
 * off first. Null when nothing is short.
 */
export function stockShortWarning(names: readonly string[] | undefined): string | null {
  if (!names?.length) return null;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} dan ${names[names.length - 1]}`;
  return `Stok ${list} sudah habis. Tawarkan ganti atau batalkan item dulu.`;
}
