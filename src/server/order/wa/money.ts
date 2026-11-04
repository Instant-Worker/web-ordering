import { formatRupiah } from "@/lib/printing/layout";

/** "Rp88.000" from integer rupiah. A fraction is a bug upstream and throws rather than being rounded. */
export function waRupiah(amount: number): string {
  return `Rp${formatRupiah(amount)}`;
}
