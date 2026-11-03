const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Said when "Sampai" is before "Dari" (T-REK-41). The shared report filter would swap them; here they are refused. */
export const REVERSED_RANGE_MESSAGE = 'Tanggal "Sampai" tidak boleh sebelum tanggal "Dari". Perbaiki tanggalnya, lalu tampilkan lagi.';

/** True when both dates are given and the end is before the start. ISO dates compare as text. */
export function isReversedRange(from: string | null | undefined, to: string | null | undefined): boolean {
  return Boolean(from && to && DATE.test(from) && DATE.test(to) && from > to);
}
