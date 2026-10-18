export const CHANNEL_NAMES: Record<string, string> = {
  dine_in: "Makan di tempat",
  takeaway: "Bawa pulang",
  delivery: "Antar",
};

export const PAYMENT_TIMING_NAMES: Record<string, { label: string; help: string }> = {
  pay_per_order: { label: "Bayar tiap pesan", help: "Tamu bayar online sebelum pesanan dikirim ke dapur." },
  pay_at_counter: { label: "Bayar di kasir", help: "Pesanan langsung ke dapur. Tamu bayar tunai atau kartu di kasir; Tunai ikut menyala saat staf yang boleh mengatur Pembayaran menyimpan saluran ini." },
  open_bill: { label: "Open bill", help: "Pesanan dicatat per meja, tamu bayar sekali di akhir." },
};
