/*
 * The eight agent cards of the gallery (AGT-11, board 15 Nov 2026). `id` is the server persona (`src/server/agent/personas.ts`)
 * or "auto"; `name` is the face the owner sees. Names are the designer's proposal and still need the owner's word; the
 * art is a placeholder (see PersonaAvatar) until final illustrations are made or licensed.
 */
export type CardId = "keuangan" | "pajak" | "operasional" | "kasir" | "crm" | "owner" | "onboarding" | "auto";

export interface PersonaCard {
  id: CardId;
  name: string;
  field: string;
  about: string;
  /** The persona's colour: text on it is white and passes AA (designer's tokens). */
  color: string;
  /** The soft background of the avatar. */
  tint: string;
  letter: string;
}

export const PERSONA_CARDS: readonly PersonaCard[] = [
  { id: "keuangan", name: "Kira", field: "Keuangan", about: "Penjualan, laba rugi, food cost, dan biaya. Setiap angka datang dari laporan Studio.", color: "#0b6477", tint: "#cfeaf0", letter: "K" },
  { id: "pajak", name: "Pita", field: "Pajak", about: "Rekap PB1 dan estimasi bulan ini, lengkap dengan rumus dan asumsinya.", color: "#213a57", tint: "#d5def0", letter: "P" },
  { id: "operasional", name: "Dika", field: "Operasional", about: "Pesanan menurut status: yang menunggu, diproses, selesai, dan dibatalkan.", color: "#1d6b4f", tint: "#d6efe3", letter: "D" },
  { id: "kasir", name: "Kasa", field: "Kasir dan POS", about: "Pembayaran menurut metode dan uang yang dikembalikan.", color: "#7a4a12", tint: "#f3e2c8", letter: "Ks" },
  { id: "crm", name: "Rumi", field: "Pelanggan", about: "Jumlah anggota baru, pembeli, dan pelanggan yang kembali. Hanya jumlah, tanpa nama.", color: "#8a2f55", tint: "#f1d6e1", letter: "R" },
  { id: "owner", name: "Orin", field: "Owner", about: "Ringkasan hari dan tanya jawab lanjutan tentang toko Anda.", color: "#4b3a7a", tint: "#e0daf0", letter: "O" },
  { id: "onboarding", name: "Mula", field: "Onboarding", about: "Memeriksa kesiapan menu: foto, harga, dan kategori yang belum lengkap.", color: "#2f5f8a", tint: "#d3e3f3", letter: "M" },
  { id: "auto", name: "Otomatis", field: "Pilih untuk saya", about: "Tidak yakin harus tanya siapa? Pertanyaan diarahkan ke agen yang tepat.", color: "#0b6477", tint: "#d9f3ea", letter: "Au" },
];

export const cardFor = (id: string): PersonaCard => PERSONA_CARDS.find((c) => c.id === id) ?? PERSONA_CARDS[0];

/** The event that opens the floating panel from anywhere (a gallery card, the Beranda box). */
export const AGENT_OPEN_EVENT = "servana:agent-open";
/** `send` asks the question at once (a tapped suggestion); without it the question only fills the box. */
export type AgentOpenDetail = { persona?: CardId; question?: string; send?: boolean };
