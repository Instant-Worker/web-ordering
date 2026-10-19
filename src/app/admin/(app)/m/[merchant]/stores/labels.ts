import { PAYMENT_TIMING_LABEL } from "@/lib/stores/owner-words";

export const CHANNEL_NAMES: Record<string, string> = {
  dine_in: "Makan di tempat",
  takeaway: "Bawa pulang",
  delivery: "Antar",
};

export const PAYMENT_TIMING_NAMES: Record<string, { label: string; help: string }> = {
  pay_per_order: { label: PAYMENT_TIMING_LABEL.pay_per_order, help: "Tamu bayar online sebelum pesanan dikirim ke dapur." },
  pay_at_counter: { label: PAYMENT_TIMING_LABEL.pay_at_counter, help: "Pesanan langsung ke dapur. Tamu bayar tunai atau kartu di kasir; Tunai ikut menyala saat staf yang boleh mengatur Pembayaran menyimpan saluran ini." },
  open_bill: { label: PAYMENT_TIMING_LABEL.open_bill, help: "Pesanan dicatat per meja, tamu bayar sekali di akhir." },
};
