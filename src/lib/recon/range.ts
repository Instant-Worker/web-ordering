/** T-REK-41: "Dari" after "Sampai" is refused with a message instead of being swapped without a word. */
export const REVERSED_RANGE_MESSAGE = 'Tanggal "Dari" lebih akhir dari "Sampai". Perbaiki rentang tanggalnya, lalu tekan Tampilkan.';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export function isReversedRange(from: string | null, to: string | null): boolean {
  return Boolean(from && to && DATE.test(from) && DATE.test(to) && from > to);
}
