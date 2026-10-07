import { formatIdr } from "@/lib/ordering/cart";
import type { PromotionKind, PromotionRule } from "@/server/promotions/engine";
import type { PromotionStatus } from "@/server/promotions/admin";

/** Names and one-line help for each kind, as Studio shows them. */
export const KIND_LABELS: Record<PromotionKind, { label: string; help: string; example: string }> = {
  bill_discount: {
    label: "Diskon total belanja",
    help: "Potongan dari total pesanan, setelah promo dish.",
    example: "Contoh: diskon 10% maksimal Rp20.000 untuk belanja minimal Rp100.000.",
  },
  dish_discount: {
    label: "Diskon dish",
    help: "Potongan per porsi untuk dish atau kategori yang dipilih. Pilihan kustomisasi tetap harga penuh.",
    example: "Contoh: semua dish di kategori Pastry potong Rp5.000 per porsi.",
  },
  special_price: {
    label: "Harga khusus",
    help: "Dish yang dipilih dijual dengan harga tetap selama promo berjalan. Dish yang harganya sudah di bawah harga ini tidak berubah.",
    example: "Contoh: kopi susu Rp15.000 setiap Senin, 07:00–10:00.",
  },
  buy_x_get_y: {
    label: "Beli X gratis Y",
    help: "Setiap kali tamu membeli X dish yang dipilih, Y dish didiskon. Yang didiskon selalu yang termurah.",
    example: "Contoh: beli 2 minuman kopi, 1 gratis (diskon 100%).",
  },
  free_item: {
    label: "Gratis dish dengan minimal belanja",
    help: "Dish hadiah jadi gratis kalau belanja lainnya mencapai minimal. Tamu tetap menambahkan dish itu ke keranjang.",
    example: "Contoh: 1 croissant gratis untuk belanja minimal Rp100.000.",
  },
};

export const STATUS_LABELS: Record<PromotionStatus, { label: string; tone?: "success" | "accent" | "warning" }> = {
  active: { label: "Aktif", tone: "success" },
  scheduled: { label: "Terjadwal", tone: "accent" },
  ended: { label: "Selesai" },
  off: { label: "Nonaktif", tone: "warning" },
  no_store: { label: "Tanpa toko", tone: "warning" },
  needs_code: { label: "Perlu kode voucher, belum berlaku", tone: "warning" },
};

export const DAY_SHORT = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"] as const;
export const CHANNEL_NAMES: Record<string, string> = { dine_in: "Makan di tempat", takeaway: "Bawa pulang" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
export function dateText(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** What the promo takes off, in a few words. */
export function valueText(rule: PromotionRule, dishName: (id: string) => string): string {
  switch (rule.kind) {
    case "bill_discount":
    case "dish_discount": {
      const off = rule.valueType === "percent" ? `${rule.value}%` : formatIdr(rule.value);
      const cap = rule.maxDiscount !== null ? `, maks. ${formatIdr(rule.maxDiscount)}` : "";
      return rule.kind === "dish_discount" && rule.valueType === "amount" ? `${off} per porsi` : `${off}${cap}`;
    }
    case "special_price":
      return `Harga ${formatIdr(rule.value)}`;
    case "buy_x_get_y": {
      const reward = rule.rewardDishId ? dishName(rule.rewardDishId) : null;
      const off = rule.value === 100 ? "gratis" : `diskon ${rule.value}%`;
      return `Beli ${rule.buyQty} dapat ${rule.getQty}${reward ? ` ${reward}` : ""} ${off}${rule.maxDiscount !== null ? `, maks. ${formatIdr(rule.maxDiscount)}` : ""}`;
    }
    case "free_item":
      return `Gratis ${rule.value} × ${rule.rewardDishId ? dishName(rule.rewardDishId) : "dish"}`;
  }
}

/** When it runs: dates, days, time window. */
export function scheduleText(rule: PromotionRule): string {
  const parts: string[] = [];
  if (rule.startsOn && rule.endsOn) parts.push(rule.startsOn === rule.endsOn ? dateText(rule.startsOn) : `${dateText(rule.startsOn)} – ${dateText(rule.endsOn)}`);
  else if (rule.startsOn) parts.push(`Mulai ${dateText(rule.startsOn)}`);
  else if (rule.endsOn) parts.push(`Sampai ${dateText(rule.endsOn)}`);
  else parts.push("Tanpa batas tanggal");
  parts.push(rule.daysOfWeek ? rule.daysOfWeek.map((d) => DAY_SHORT[d - 1]).join(", ") : "Setiap hari");
  parts.push(rule.timeStart && rule.timeEnd ? `${rule.timeStart}–${rule.timeEnd} waktu toko` : "Sepanjang jam buka");
  return parts.join(" · ");
}

/** Who and how often: minimum, members, limits. */
export function conditionText(rule: PromotionRule): string[] {
  const parts: string[] = [];
  if (rule.minSpend > 0) parts.push(`Min. belanja ${formatIdr(rule.minSpend)}`);
  if (rule.memberOnly) parts.push("Khusus member");
  if (rule.perCustomerLimit !== null) parts.push(`${rule.perCustomerLimit}× per tamu`);
  if (rule.usageLimit !== null) parts.push(`Kuota ${rule.usageLimit.toLocaleString("id-ID")}`);
  return parts;
}
