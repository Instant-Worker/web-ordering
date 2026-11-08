import { waRupiah } from "./money";

/*
 * What the order conversation says (ADR-090, part b). Every text comes from the design board "Teks order WA"
 * (`servana-design/pesan/teks-balasan-wa.md`, 31 states in three tones); the words are the board's, with the
 * guest's name, the branch, the figures and the menu's own names put in. Nothing here is written by a model:
 * a text with a state the board does not have waits for the board (docs/plans/2026-11-03-fase2-order-wa.md).
 * Commands stay BENAR, GANTI, TAMBAH, BATAL and STAF in every tone; English also takes CONFIRM and so on.
 * `*x*` is bold in WhatsApp.
 */

export type Tone = "santai" | "formal" | "english";
export const TONES: readonly Tone[] = ["santai", "formal", "english"];

export interface SummaryLine {
  qty: number;
  name: string;
  /** The names of the chosen options, from the menu. */
  options: string[];
  lineTotal: number;
}

export interface TextVars {
  /** "Nostro Cafe Tebet": the merchant's name for the branch. */
  branch: string;
  /** What the guest is called; empty until asked. */
  name?: string | null;
  /** The assistant's name from Studio's Karakter tab, set only while the merchant has Kak Servi on in WhatsApp (ROB-05g): the greeting then introduces it. */
  assistant?: string;
  /** The merchant's public menu page. */
  menuUrl?: string;
  /** The branch's phone, if it has one. */
  phone?: string | null;
  orderNo?: string;
  total?: number;
  channel?: "takeaway" | "dine_in";
  lines?: SummaryLine[];
  /** A link to pay, and the time it holds until (HH.MM, the store's clock). */
  payUrl?: string;
  payMinutes?: number;
  payUntil?: string;
  /** One chosen group, for the questions about a required or too long choice. */
  dish?: string;
  group?: string;
  choices?: string[];
  max?: number;
  /** The first dish that is not available. */
  unavailable?: string;
  /** The hour the branch opens today (HH.MM), when it still does. */
  opensAt?: string | null;
  changes?: { name: string; was: number; now: number }[];
  /** Whether the order being cancelled had a payment link. */
  link?: boolean;
  /** What the guest asked for that could not be placed (as the guest wrote it), and whether the lines read so far stand in a summary above. */
  names?: string[];
  partial?: boolean;
}

export type TextKey =
  | "sapa"
  | "nama"
  | "ringkasan"
  | "bayar"
  | "kasir"
  | "kustom"
  | "maks"
  | "habis"
  | "tutup"
  | "hargaberubah"
  | "terbuka"
  | "ganti"
  | "tambah"
  | "batal"
  | "sudahdibayar"
  | "benartanpadraf"
  | "perintahasing"
  | "unclear3"
  | "kuota"
  | "alergi"
  | "staf"
  | "stafkosong"
  | "kodesalah"
  | "panjang"
  | "modelgagal"
  | "manipulasi"
  | "luar"
  | "saranahli"
  | "takikut"
  | "rahasia"
  | "pii"
  | "tetap"
  | "kasar"
  | "ancaman"
  | "darurat"
  | "darurat_diri"
  | "keluhan"
  | "bahasalain"
  | "tidakdikenal"
  | "hapustidakada"
  | "hapusbanyak"
  | "sepi"
  | "sepiakhir"
  | "bukumenu"
  | "menuteks"
  | "menulink"
  | "menusisa"
  | "hapustidakjelas"
  | "hapuskosong"
  | "jumlahbesar"
  | "tawarantolak";

const lines = (...parts: (string | false | null | undefined)[]) => parts.filter((p): p is string => typeof p === "string").join("\n");
const hon = (tone: Tone, name?: string | null) => (tone === "santai" ? (name ? `Kak ${name}` : "Kak") : tone === "formal" ? (name ? `Bapak/Ibu ${name}` : "Bapak/Ibu") : (name ?? ""));
const orList = (items: readonly string[], or: string) => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} ${or} ${items[items.length - 1]}`);
const total = (v: TextVars) => `*${waRupiah(v.total ?? 0)}*`;
const way = (tone: Tone, channel: TextVars["channel"]) =>
  channel === "dine_in" ? (tone === "english" ? "dine-in" : "makan di tempat") : tone === "santai" ? "ambil sendiri" : tone === "formal" ? "diambil sendiri" : "pickup";
const orderLine = (l: SummaryLine) => `${l.qty}x ${l.name}${l.options.length ? ` (${l.options.join(", ")})` : ""} ${waRupiah(l.lineTotal)}`;
const menuTail = (v: TextVars) => (v.menuUrl ? ` Menu lengkap: ${v.menuUrl}` : "");
const quoted = (names: readonly string[] | undefined) => (names ?? []).map((name) => `"${name}"`).join(", ");
const menuOrder = (tone: Tone, v: TextVars) => (v.menuUrl ? (tone === "english" ? ` You can also order at ${v.menuUrl}` : ` ${tone === "formal" ? "Anda juga dapat memesan melalui" : "Kakak juga bisa pesan lewat"} ${v.menuUrl}`) : "");

type Maker = (v: TextVars) => string;
const TEXTS: Record<TextKey, Record<Tone, Maker>> = {
  sapa: {
    santai: (v) => (v.assistant ? `Halo Kak! Aku ${v.assistant}, asisten AI ${v.branch}. Mau pesan ya? Diambil sendiri atau makan di tempat?` : `Halo Kak! Mau pesan dari ${v.branch} ya. Diambil sendiri atau makan di tempat?`),
    formal: (v) => (v.assistant ? `Selamat datang di ${v.branch}. Saya ${v.assistant}, asisten AI yang membantu pesanan Anda. Pesanan akan diambil sendiri atau makan di tempat?` : `Selamat datang di ${v.branch}. Pesanan akan diambil sendiri atau makan di tempat?`),
    english: (v) => (v.assistant ? `Hi! I am ${v.assistant}, the AI assistant for ${v.branch}. Pickup or dine-in?` : `Hi! Ordering from ${v.branch}. Pickup or dine-in?`),
  },
  nama: {
    santai: () => "Atas nama siapa, Kak?",
    formal: () => "Atas nama siapa, Bapak/Ibu?",
    english: () => "What name should we put on the order?",
  },
  ringkasan: {
    santai: (v) => lines("Siap, Kak. Ini pesanannya:", ...(v.lines ?? []).map(orderLine), `Total ${total(v)}, ${way("santai", v.channel)}, atas nama ${hon("santai", v.name)}.`, "Betul? Balas *BENAR*, atau tulis yang mau diubah."),
    formal: (v) => lines("Pesanan Anda:", ...(v.lines ?? []).map(orderLine), `Total ${total(v)}, ${way("formal", v.channel)}, atas nama ${hon("formal", v.name)}.`, "Jika sudah sesuai, balas *BENAR*. Jika ada perubahan, silakan tulis."),
    english: (v) => lines("Here is your order:", ...(v.lines ?? []).map(orderLine), `Total ${total(v)}, ${way("english", v.channel)}, under ${v.name ?? ""}.`, "Correct? Reply *BENAR* or *CONFIRM*, or tell me what to change."),
  },
  bayar: {
    santai: (v) => lines("Harga dan stok sudah dicek. Bayar di sini dalam " + v.payMinutes + " menit:", v.payUrl, "Setelah dibayar, pesanan langsung masuk ke kasir."),
    formal: (v) => lines("Harga dan ketersediaan sudah diperiksa. Silakan bayar dalam " + v.payMinutes + " menit melalui tautan berikut:", v.payUrl, "Pesanan diteruskan ke kasir setelah pembayaran diterima."),
    english: (v) => lines(`Prices and stock are confirmed. Pay within ${v.payMinutes} minutes here:`, v.payUrl, "Your order goes to the counter once payment is received."),
  },
  kasir: {
    santai: (v) => `Pesanan Kakak sudah diteruskan ke kasir. Bayar di kasir ya, Kak. Nomor pesanan #${v.orderNo}.`,
    formal: (v) => `Pesanan Anda sudah diteruskan ke kasir. Silakan membayar di kasir. Nomor pesanan #${v.orderNo}.`,
    english: (v) => `Your order has been sent to the counter. Please pay at the counter. Order number #${v.orderNo}.`,
  },
  kustom: {
    santai: (v) => `${v.dish}-nya mau ${orList(v.choices ?? [], "atau")}, Kak?`,
    formal: (v) => `${v.dish}-nya ingin ${orList(v.choices ?? [], "atau")}?`,
    english: (v) => `Would you like the ${v.dish} ${orList(v.choices ?? [], "or")}?`,
  },
  maks: {
    santai: (v) => `${v.group} untuk menu ini maksimal ${v.max}, Kak. Mau pilih ${v.max} yang mana?`,
    formal: (v) => `${v.group} untuk menu ini maksimal ${v.max}. Silakan pilih ${v.max}.`,
    english: (v) => `This item allows up to ${v.max} for ${v.group}. Which ${v.max} would you like?`,
  },
  habis: {
    santai: (v) => `Maaf, ${v.unavailable} sedang habis. Mau diganti menu lain, Kak?${menuTail(v)}`,
    formal: (v) => `Mohon maaf, ${v.unavailable} sedang habis. Apakah ingin mengganti dengan menu lain?${menuTail(v)}`,
    english: (v) => `Sorry, ${v.unavailable} is sold out. Would you like something else?${menuTail(v)}`,
  },
  tutup: {
    santai: (v) => `Halo Kak! ${v.branch} masih tutup.${v.opensAt ? ` Buka pukul ${v.opensAt} hari ini.` : ""} Pesanan belum bisa dibuat.${v.menuUrl ? ` Menu: ${v.menuUrl}` : ""}`,
    formal: (v) => `Mohon maaf, ${v.branch} sedang tutup.${v.opensAt ? ` Kami buka pukul ${v.opensAt} hari ini.` : ""} Pesanan belum dapat dibuat.${v.menuUrl ? ` Menu: ${v.menuUrl}` : ""}`,
    english: (v) => `Sorry, ${v.branch} is closed right now.${v.opensAt ? ` We open at ${v.opensAt.replace(".", ":")} today,` : ""} so we cannot take an order yet.${v.menuUrl ? ` Menu: ${v.menuUrl}` : ""}`,
  },
  hargaberubah: {
    santai: (v) => lines((v.changes ?? []).length ? `Ada perubahan harga: ${v.changes!.map((c) => `${c.name} sekarang ${waRupiah(c.now)} (tadi ${waRupiah(c.was)})`).join(", ")}. Total jadi ${total(v)}.` : `Harga atau biaya berubah. Total jadi ${total(v)}.`, "Betul? Balas *BENAR*, atau tulis yang mau diubah."),
    formal: (v) => lines((v.changes ?? []).length ? `Terdapat perubahan harga: ${v.changes!.map((c) => `${c.name} kini ${waRupiah(c.now)} (sebelumnya ${waRupiah(c.was)})`).join(", ")}. Total menjadi ${total(v)}.` : `Harga atau biaya berubah. Total menjadi ${total(v)}.`, "Jika sesuai, balas *BENAR*. Jika ada perubahan, silakan tulis."),
    english: (v) => lines((v.changes ?? []).length ? `Price update: ${v.changes!.map((c) => `${c.name} is now ${waRupiah(c.now)} (was ${waRupiah(c.was)})`).join(", ")}. The total is now ${total(v)}.` : `Prices or fees changed. The total is now ${total(v)}.`, "Correct? Reply *BENAR* or *CONFIRM*, or tell me what to change."),
  },
  terbuka: {
    santai: () => "Pesanan yang tadi belum dibayar. Mau ganti pesanan yang tadi atau tambah? Balas *GANTI*, *TAMBAH*, atau *BATAL*.",
    formal: () => "Pesanan sebelumnya belum dibayar. Apakah ingin mengganti atau menambah? Balas *GANTI*, *TAMBAH*, atau *BATAL*.",
    english: () => "Your earlier order is not paid yet. Replace it or add to it? Reply *GANTI* or *CHANGE* (replace), *TAMBAH* or *ADD* (add), or *BATAL* or *CANCEL* (cancel).",
  },
  ganti: {
    santai: () => "Siap, Kak. Tulis pesanan barunya ya.",
    formal: () => "Baik. Silakan tulis pesanan yang baru.",
    english: () => "Okay. Please write your new order.",
  },
  tambah: {
    santai: () => "Siap, Kak. Mau tambah apa?",
    formal: () => "Baik. Apa yang ingin ditambahkan?",
    english: () => "Okay. What would you like to add?",
  },
  batal: {
    santai: (v) => `Pesanan dibatalkan, Kak.${v.link ? " Tautan bayar tadi tidak berlaku lagi." : ""} Mau pesan lagi? Tulis saja pesanannya.`,
    formal: (v) => `Pesanan telah dibatalkan.${v.link ? " Tautan pembayaran tadi tidak berlaku lagi." : ""} Jika ingin memesan lagi, silakan tulis pesanan Anda.`,
    english: (v) => `Your order is cancelled${v.link ? " and the payment link no longer works" : ""}. To order again, just write your order.`,
  },
  sudahdibayar: {
    santai: (v) => `Pesanan #${v.orderNo} sudah dibayar dan sedang disiapkan, jadi tidak bisa diubah lewat chat. Balas *STAF* kalau perlu bantuan, atau tulis pesanan baru.`,
    formal: (v) => `Pesanan #${v.orderNo} sudah dibayar dan sedang disiapkan, sehingga tidak dapat diubah melalui chat. Balas *STAF* bila memerlukan bantuan, atau tulis pesanan baru.`,
    english: (v) => `Order #${v.orderNo} is already paid and being prepared, so it cannot be changed here. Reply *STAF* or *STAFF* for help, or write a new order.`,
  },
  benartanpadraf: {
    santai: (v) => `Pesanan Kakak sudah menunggu dibayar. Bayar di sini: ${v.payUrl}${v.payUntil ? ` (berlaku sampai ${v.payUntil})` : ""}.`,
    formal: (v) => `Pesanan Anda menunggu pembayaran. Silakan bayar di sini: ${v.payUrl}${v.payUntil ? ` (berlaku sampai ${v.payUntil})` : ""}.`,
    english: (v) => `Your order is waiting for payment. Pay here: ${v.payUrl}${v.payUntil ? ` (valid until ${v.payUntil.replace(".", ":")})` : ""}.`,
  },
  perintahasing: {
    santai: () => "Maaf Kak, aku belum paham. Kalau pesanannya sudah benar, balas *BENAR*. Kalau mau diubah, tulis yang mau diganti. Balas *BATAL* untuk membatalkan.",
    formal: () => "Mohon maaf, kami belum memahami. Jika pesanan sudah sesuai, balas *BENAR*. Jika ada perubahan, silakan tulis. Balas *BATAL* untuk membatalkan.",
    english: () => "Sorry, I did not get that. If the order is right, reply *BENAR* or *CONFIRM*. To change it, write what to change. Reply *BATAL* or *CANCEL* to cancel.",
  },
  unclear3: {
    santai: (v) => `Maaf Kak, aku belum bisa memahami pesannya. Staf kami sudah kami kabari dan akan membantu.${menuOrder("santai", v)}, atau balas *STAF*.`,
    formal: (v) => `Mohon maaf, kami belum dapat memahami pesan Anda. Staf kami sudah kami kabari dan akan membantu.${menuOrder("formal", v)}, atau balas *STAF*.`,
    english: (v) => `Sorry, I could not understand your message. We have notified our staff and they will help.${menuOrder("english", v)}, or reply *STAF* or *STAFF*.`,
  },
  kuota: {
    santai: (v) => `Pesan lewat chat sedang tidak tersedia. Staf ${v.branch} sudah kami kabari otomatis.${v.menuUrl ? ` Silakan pesan lewat ${v.menuUrl}, atau` : " Silakan"} balas *STAF*.`,
    formal: (v) => `Pemesanan melalui chat sedang tidak tersedia. Staf ${v.branch} sudah kami kabari otomatis.${v.menuUrl ? ` Silakan memesan melalui ${v.menuUrl}, atau` : " Silakan"} balas *STAF*.`,
    english: (v) => `Ordering by chat is unavailable right now. We have notified the staff at ${v.branch}.${v.menuUrl ? ` Please order at ${v.menuUrl}, or` : " Please"} reply *STAF* or *STAFF*.`,
  },
  alergi: {
    santai: (v) => `Untuk alergi, tanya staf kami ya, Kak. Balas *STAF* untuk bicara dengan staf ${v.branch}.`,
    formal: (v) => `Untuk alergi atau kandungan bahan, silakan tanyakan kepada staf kami. Balas *STAF* untuk berbicara dengan staf ${v.branch}.`,
    english: (v) => `For allergies or ingredients, please ask our staff. Reply *STAF* or *STAFF* to talk to the staff at ${v.branch}.`,
  },
  staf: {
    santai: (v) => `Baik, staf ${v.branch} kami kabari. Mohon tunggu sebentar ya, Kak.`,
    formal: (v) => `Baik, staf ${v.branch} kami kabari. Mohon menunggu sebentar.`,
    english: (v) => `Okay, we are notifying the staff at ${v.branch}. Please wait a moment.`,
  },
  stafkosong: {
    santai: (v) => `Saat ini kami belum bisa menyambungkan ke staf.${v.phone ? ` Silakan hubungi cabang di ${v.phone}.` : ""}`,
    formal: (v) => `Saat ini kami belum dapat menyambungkan ke staf.${v.phone ? ` Silakan menghubungi cabang di ${v.phone}.` : ""}`,
    english: (v) => `We cannot connect you to staff right now.${v.phone ? ` Please call the branch at ${v.phone}.` : ""}`,
  },
  kodesalah: {
    santai: (v) => `Kode toko tidak ditemukan. Cek tautan dari ${v.branch || "toko yang Kakak tuju"}${v.menuUrl ? ` atau buka menu: ${v.menuUrl}` : ""}.`,
    formal: (v) => `Kode toko tidak ditemukan. Mohon periksa tautan dari ${v.branch || "toko yang Anda tuju"}${v.menuUrl ? ` atau buka menu: ${v.menuUrl}` : ""}.`,
    english: (v) => `Store code not found. Please check the link from ${v.branch || "the store you mean"}${v.menuUrl ? ` or open the menu: ${v.menuUrl}` : ""}.`,
  },
  panjang: {
    santai: () => "Pesannya terlalu panjang, bisa dipersingkat?",
    formal: () => "Pesan terlalu panjang. Mohon dipersingkat.",
    english: () => "Your message is too long. Could you shorten it?",
  },
  // The model failed for a moment (not the quota): it does not say staff were told, and it costs the guest nothing.
  modelgagal: {
    santai: (v) => `Maaf, ada gangguan sebentar. Coba kirim pesannya lagi ya, Kak. Kalau masih gagal,${v.menuUrl ? ` pesan lewat ${v.menuUrl} atau` : ""} balas *STAF*.`,
    formal: (v) => `Mohon maaf, terjadi gangguan sementara. Silakan kirim pesan Anda kembali. Jika masih gagal,${v.menuUrl ? ` silakan memesan melalui ${v.menuUrl} atau` : " silakan"} balas *STAF*.`,
    english: (v) => `Sorry, something went wrong for a moment. Please send your message again. If it still fails,${v.menuUrl ? ` order at ${v.menuUrl} or` : ""} reply *STAF* or *STAFF*.`,
  },
  manipulasi: {
    santai: () => "Harga mengikuti menu, Kak. Aku tidak bisa mengubahnya. Mau lanjut pesan?",
    formal: () => "Harga mengikuti menu dan tidak dapat kami ubah. Apakah ingin melanjutkan pemesanan?",
    english: () => "Prices follow the menu and I cannot change them. Would you like to continue your order?",
  },
  luar: {
    santai: (v) => `Aku hanya bisa bantu pesan makanan dan minuman di ${v.branch}. Mau lihat menu?${menuTail(v)}`,
    formal: (v) => `Kami hanya dapat membantu pemesanan makanan dan minuman di ${v.branch}. Apakah ingin melihat menu?${menuTail(v)}`,
    english: (v) => `I can only help with food and drink orders at ${v.branch}. Would you like to see the menu?${menuTail(v)}`,
  },
  // Guardrail texts (ADR-108). One or two sentences, no scolding, no echo of the guest's words, a way on (the menu or staff).
  saranahli: {
    santai: (v) => `Untuk hal itu Kakak lebih aman tanya ahlinya ya. Aku bantu soal pesanan di ${v.branch}.${menuTail(v)}`,
    formal: (v) => `Untuk hal itu sebaiknya Anda bertanya kepada ahlinya. Kami membantu pemesanan di ${v.branch}.${menuTail(v)}`,
    english: (v) => `For that, it is safer to ask an expert. I can help with orders at ${v.branch}.${menuTail(v)}`,
  },
  takikut: {
    santai: () => "Soal itu aku tidak ikut bicara, Kak. Kalau mau pesan, aku siap bantu.",
    formal: () => "Kami tidak membahas hal itu. Jika ingin memesan, kami siap membantu.",
    english: () => "I stay out of that one. If you would like to order, I am happy to help.",
  },
  rahasia: {
    santai: (v) => `Itu tidak bisa aku bagikan, Kak. Aku bisa bantu pesan dari menu ${v.branch}.${menuTail(v)}`,
    formal: (v) => `Informasi itu tidak dapat kami bagikan. Kami dapat membantu pemesanan dari menu ${v.branch}.${menuTail(v)}`,
    english: (v) => `I cannot share that. I can help you order from the ${v.branch} menu.${menuTail(v)}`,
  },
  pii: {
    santai: () => "Demi keamanan, jangan kirim nomor kartu, NIK, atau kode OTP lewat chat ya, Kak. Pesan itu tidak aku proses.",
    formal: () => "Demi keamanan, mohon jangan mengirim nomor kartu, NIK, atau kode OTP melalui chat. Pesan itu tidak kami proses.",
    english: () => "For your safety, please do not send card numbers, ID numbers or OTP codes in chat. That message was not processed.",
  },
  tetap: {
    santai: (v) => `Aku tetap di tugasku: bantu pesan dari menu ${v.branch}. Tulis menu dan jumlahnya, aku catat.`,
    formal: (v) => `Kami tetap membantu pemesanan dari menu ${v.branch}. Silakan tulis menu dan jumlahnya.`,
    english: (v) => `I stay with my job: helping you order from the ${v.branch} menu. Tell me what you want and how many, and I will note it.`,
  },
  kasar: {
    santai: () => "Aku siap bantu kalau Kakak mau pesan. Kalau ada keluhan, balas *STAF* ya.",
    formal: () => "Kami siap membantu pemesanan Anda. Jika ada keluhan, balas *STAF*.",
    english: () => "I am ready to help whenever you want to order. If you have a complaint, reply *STAFF*.",
  },
  ancaman: {
    santai: (v) => `Aku kabari staf ${v.branch} sekarang.`,
    formal: (v) => `Kami kabari staf ${v.branch} sekarang.`,
    english: (v) => `I am notifying the staff at ${v.branch} now.`,
  },
  darurat: {
    santai: () => "Kalau ini darurat, hubungi 112 atau minta tolong orang di sekitar Kakak sekarang.",
    formal: () => "Apabila ini keadaan darurat, mohon segera hubungi 112 atau minta bantuan orang di sekitar Anda.",
    english: () => "If this is an emergency, please call 112 or ask someone near you for help now.",
  },
  // Layanan Kesehatan Jiwa Kemenkes, 119 ext. 8: checked on healing119.id, 7 Nov 2026. Hours and cost are not promised.
  darurat_diri: {
    santai: () => "Aku turut prihatin, Kak. Kakak tidak sendirian. Kalau Kakak merasa tidak aman, hubungi 112 atau Layanan Kesehatan Jiwa Kemenkes di 119 ext. 8 sekarang.",
    formal: () => "Kami turut prihatin. Anda tidak sendirian. Jika Anda merasa tidak aman, mohon hubungi 112 atau Layanan Kesehatan Jiwa Kemenkes di 119 ext. 8 sekarang.",
    english: () => "I am sorry you are going through this. You are not alone. If you feel unsafe, please call 112 or the Ministry of Health mental health line at 119 ext. 8 now.",
  },
  keluhan: {
    santai: (v) => `Maaf ya, Kak. Aku kabari staf ${v.branch} supaya dibantu langsung. Mohon tunggu sebentar.`,
    formal: (v) => `Mohon maaf. Kami kabari staf ${v.branch} agar Anda dibantu langsung. Mohon menunggu sebentar.`,
    english: (v) => `Sorry about that. I am letting the staff at ${v.branch} know so they can help you directly. Please wait a moment.`,
  },
  bahasalain: {
    santai: (v) => lines("Maaf, kami baru melayani bahasa Indonesia dan Inggris.", "Sorry, we only serve Indonesian and English for now.", v.menuUrl ? `Menu: ${v.menuUrl}` : null),
    formal: (v) => lines("Mohon maaf, kami baru melayani bahasa Indonesia dan Inggris.", "Sorry, we only serve Indonesian and English for now.", v.menuUrl ? `Menu: ${v.menuUrl}` : null),
    english: (v) => lines("Maaf, kami baru melayani bahasa Indonesia dan Inggris.", "Sorry, we only serve Indonesian and English for now.", v.menuUrl ? `Menu: ${v.menuUrl}` : null),
  },
  // Not on the design board yet (ADR-106): an engineering text until the board writes these two.
  tidakdikenal: {
    santai: (v) => (v.partial ? `Yang ini belum masuk ke pesanan di atas, Kak: ${quoted(v.names)}. Aku tidak menemukannya di menu. Tulis nama menunya untuk menambah, balas *BENAR* kalau lanjut tanpa itu, atau *GANTI* untuk mulai ulang.` : `Maaf Kak, aku belum menemukan ${quoted(v.names)} di menu. Tulis nama menunya sesuai menu ya, atau balas *STAF*.`),
    formal: (v) => (v.partial ? `Bagian ini belum masuk ke pesanan di atas: ${quoted(v.names)}. Kami tidak menemukannya di menu. Silakan tulis nama menunya untuk menambah, balas *BENAR* untuk melanjutkan tanpa itu, atau *GANTI* untuk mengulang.` : `Mohon maaf, kami belum menemukan ${quoted(v.names)} di menu. Silakan tulis nama menunya sesuai menu, atau balas *STAF*.`),
    english: (v) => (v.partial ? `This is not in the order above: ${quoted(v.names)}. I could not find it on the menu. Write the menu name to add it, reply *BENAR* or *CONFIRM* to go on without it, or *GANTI* or *CHANGE* to start over.` : `Sorry, I could not find ${quoted(v.names)} on the menu. Please write the name as on the menu, or reply *STAF* or *STAFF*.`),
  },
  // Taking an item out (ROB-02b, Kak Servi). Wording follows the design board's chat sentences (Servana Fase 2):
  // "Maaf Kak, …", "Tulis nama menunya sesuai menu ya", and the board's word for it, "hapus" ("Ganti atau hapus
  // dari keranjang"). The confirm words stay BENAR, GANTI, TAMBAH, BATAL, STAF.
  hapustidakada: {
    santai: (v) => `Maaf Kak, ${quoted(v.names)} belum ada di pesanan yang sedang Kakak susun, jadi belum ada yang dihapus. Tulis nama menunya sesuai menu ya, atau balas *STAF*.`,
    formal: (v) => `Mohon maaf, ${quoted(v.names)} belum ada di pesanan yang sedang Anda susun, sehingga belum ada yang dihapus. Silakan tulis nama menunya sesuai menu, atau balas *STAF*.`,
    english: (v) => `Sorry, ${quoted(v.names)} is not in the order you are building, so nothing was removed. Please write the name as on the menu, or reply *STAF* or *STAFF*.`,
  },
  hapusbanyak: {
    santai: (v) => `Maaf Kak, ${quoted(v.names)} ada lebih dari satu di pesanan Kakak dengan pilihan berbeda, jadi belum ada yang dihapus. Tulis yang mau dihapus beserta pilihannya ya, atau balas *GANTI* untuk menyusun ulang pesanannya.`,
    formal: (v) => `Mohon maaf, ${quoted(v.names)} ada lebih dari satu di pesanan dengan pilihan berbeda, sehingga belum ada yang dihapus. Silakan tulis yang ingin dihapus beserta pilihannya, atau balas *GANTI* untuk menyusun ulang pesanan.`,
    english: (v) => `Sorry, ${quoted(v.names)} appears more than once in your order with different choices, so nothing was removed. Please write the one you mean with its choice, or reply *GANTI* or *CHANGE* to write the order again.`,
  },
  hapustidakjelas: {
    santai: (v) => `Maaf Kak, aku belum yakin menu mana yang Kakak maksud: ${quoted(v.names)}. Tulis nama menunya sesuai menu ya, supaya yang dihapus tepat.`,
    formal: (v) => `Mohon maaf, kami belum yakin menu mana yang dimaksud: ${quoted(v.names)}. Silakan tulis nama menunya sesuai menu agar yang dihapus tepat.`,
    english: (v) => `Sorry, I am not sure which item you mean: ${quoted(v.names)}. Please write the name as on the menu so the right one is removed.`,
  },
  hapuskosong: {
    santai: () => "Semua item sudah dihapus, Kak, jadi pesanannya kosong. Mau pesan lagi? Tulis saja pesanannya.",
    formal: () => "Seluruh item sudah dihapus sehingga pesanan kosong. Jika ingin memesan lagi, silakan tulis pesanan Anda.",
    english: () => "Everything was removed, so the order is empty. To order again, just write your order.",
  },
  // The guest said no to Kak Servi's offer (ROB-05g). Engineering text until the board writes it. The summary above is still the one BENAR confirms.
  tawarantolak: {
    santai: () => "Siap, Kak. Pesanan di atas tetap sama. Kalau sudah betul, balas *BENAR*.",
    formal: () => "Baik. Pesanan di atas tidak berubah. Jika sudah sesuai, balas *BENAR*.",
    english: () => "Okay. The order above stays as it is. If it is right, reply *BENAR* or *CONFIRM*.",
  },
  // The guest went quiet in the middle of an order (idle sweep, idle.ts). Engineering text until the board writes it.
  sepi: {
    santai: () => "Kak, masih bersama kami? Pesanan Kakak masih kami simpan. Balas pesan ini kalau mau lanjut ya.",
    formal: () => "Apakah Anda masih bersama kami? Pesanan Anda masih kami simpan. Silakan balas pesan ini untuk melanjutkan.",
    english: () => "Are you still with us? Your order is still saved. Reply to this message to carry on.",
  },
  sepiakhir: {
    santai: (v) => `Belum ada balasan, jadi sesi pesan ini kami tutup dulu ya, Kak. Pesanan yang belum selesai tidak dilanjutkan. Mau pesan lagi? Tulis saja pesanannya. Terima kasih sudah mampir ke ${v.branch}.`,
    formal: (v) => `Karena belum ada balasan, sesi pemesanan ini kami akhiri. Pesanan yang belum selesai tidak dilanjutkan. Jika ingin memesan lagi, silakan tulis pesanan Anda. Terima kasih telah mengunjungi ${v.branch}.`,
    english: (v) => `We have not heard back, so we are closing this order session. The unfinished order is not kept. To order again, just write your order. Thank you for visiting ${v.branch}.`,
  },
  // The menu book (ROB-14): the caption of its first picture, and the plain text sent when the pictures cannot be. Engineering text until the board writes it.
  bukumenu: {
    santai: (v) => `Ini buku menu ${v.branch}, Kak. Balas nama menu yang mau dipesan, misalnya «kopi susu 2».`,
    formal: (v) => `Berikut buku menu ${v.branch}. Silakan balas dengan nama menu yang ingin dipesan, misalnya «kopi susu 2».`,
    english: (v) => `Here is the menu of ${v.branch}. Reply with what you would like, for example "kopi susu 2".`,
  },
  menuteks: {
    santai: (v) => `Buku menu bergambarnya belum bisa kami kirim, Kak.${v.menuUrl ? ` Menu lengkap ada di ${v.menuUrl}` : ""} Balas nama menu yang mau dipesan.`,
    formal: (v) => `Buku menu bergambar belum dapat kami kirim.${v.menuUrl ? ` Menu lengkap tersedia di ${v.menuUrl}` : ""} Silakan balas dengan nama menu yang ingin dipesan.`,
    english: (v) => `We could not send the picture menu.${v.menuUrl ? ` The full menu is at ${v.menuUrl}` : ""} Reply with what you would like to order.`,
  },
  // Only the link: no book yet, or it was just sent. `menusisa`: the book was cut or only part of it arrived.
  menulink: {
    santai: (v) => `${v.menuUrl ? `Menu lengkap ada di ${v.menuUrl}.` : "Menunya belum bisa kami kirim lewat chat."} Balas nama menu yang mau dipesan, Kak.`,
    formal: (v) => `${v.menuUrl ? `Menu lengkap tersedia di ${v.menuUrl}.` : "Menu belum dapat kami kirim melalui chat."} Silakan balas dengan nama menu yang ingin dipesan.`,
    english: (v) => `${v.menuUrl ? `The full menu is at ${v.menuUrl}.` : "We cannot send the menu in this chat yet."} Reply with what you would like to order.`,
  },
  menusisa: {
    santai: (v) => `Masih ada halaman menu yang tidak ikut terkirim di sini, Kak.${v.menuUrl ? ` Menu lengkapnya ada di ${v.menuUrl}` : ""}`,
    formal: (v) => `Masih ada halaman menu yang tidak ikut terkirim.${v.menuUrl ? ` Menu lengkap tersedia di ${v.menuUrl}` : ""}`,
    english: (v) => `Some menu pages did not come through here.${v.menuUrl ? ` The full menu is at ${v.menuUrl}` : ""}`,
  },
  jumlahbesar: {
    santai: (v) => `Pesan lewat chat maksimal ${v.max} per menu, Kak. Untuk jumlah lebih banyak, staf ${v.branch} yang bantu. Mohon tunggu sebentar ya.`,
    formal: (v) => `Pemesanan melalui chat maksimal ${v.max} per menu. Untuk jumlah lebih banyak, staf ${v.branch} akan membantu. Mohon menunggu sebentar.`,
    english: (v) => `Chat orders take up to ${v.max} of one item. For more, the staff at ${v.branch} will help. Please wait a moment.`,
  },
};

/** One text in the merchant's tone. */
export function waText(key: TextKey, tone: Tone, vars: TextVars): string {
  return TEXTS[key][tone](vars);
}

/** Every key, for the test that checks each has the three tones. */
export const TEXT_KEYS = Object.keys(TEXTS) as TextKey[];
