/**
 * A count of whole pieces as staff type it: "12", "1.000" (a dot groups thousands, as in rupiah) and
 * " 5 " are read. Anything with a decimal part is refused, never guessed: "1.5" and "1,5" are errors,
 * so a mistyped half is not stored as 15.
 */
export function parsePieces(
  input: string,
  label: string,
  { allowZero = false } = {},
): { ok: true; value: number } | { ok: false; error: string } {
  const text = input.trim();
  if (!/^(\d{1,3}(\.\d{3})+|\d+)$/.test(text)) {
    return { ok: false, error: `${label} harus angka bulat tanpa koma, misalnya 12 atau 1.000.` };
  }
  const value = Number(text.replaceAll(".", ""));
  if (value > 9_999_999) return { ok: false, error: `${label} terlalu besar.` };
  if (!allowZero && value === 0) return { ok: false, error: `${label} harus lebih dari 0.` };
  return { ok: true, value };
}
