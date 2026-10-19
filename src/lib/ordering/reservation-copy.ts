import type { Locale } from "./copy";

/** Guest copy for table reservations, in the same two languages as the rest of Servana Order. */

/* One sentence per language for a booking that is not there: the cancel refusal and the not-found page say the same thing. */
const NOT_FOUND_ID = "Reservasi tidak ditemukan.";
const NOT_FOUND_EN = "Booking not found.";

const id = {
  menuLink: "Reservasi meja",
  title: "Reservasi meja",
  backToMenu: "Kembali ke menu",
  closedTitle: "Belum menerima reservasi",
  closedBody: "Cabang ini belum menerima reservasi online. Hubungi cabang langsung untuk memesan meja.",
  partyHeading: "Berapa orang?",
  people: (count: number) => `${count} orang`,
  fewer: "Kurangi jumlah orang",
  more: "Tambah jumlah orang",
  partyLimit: (max: number) => `Reservasi online paling banyak ${max} orang. Untuk rombongan lebih besar, hubungi cabang.`,
  dateHeading: "Tanggal",
  datesLabel: "Pilih tanggal",
  today: "Hari ini",
  tomorrow: "Besok",
  closed: "Tutup",
  timeHeading: "Jam",
  timesLabel: "Pilih jam",
  full: "Penuh",
  loadingTimes: "Memuat jam…",
  noTimes: "Tidak ada jam yang bisa dipesan di tanggal ini. Coba tanggal lain.",
  noDates: "Cabang belum membuka jam reservasi.",
  refusedDate: "Tanggal itu tidak bisa dipesan. Pilih tanggal di atas.",
  refusedParty: (max: number) => `Reservasi online paling banyak ${max} orang.`,
  detailsHeading: "Atas nama",
  nameLabel: "Nama",
  namePlaceholder: "Nama untuk reservasi",
  phoneLabel: "Nomor HP",
  phonePlaceholder: "Misalnya 0812…",
  phoneHint: "Cabang memakai nomor ini kalau perlu menghubungimu.",
  phoneInvalid: "Nomor HP belum benar. Contoh: 0812 3456 7890.",
  nameMissing: "Isi nama untuk reservasi.",
  terms: (duration: string, cancel: string) =>
    `Tempat disiapkan selama ${duration}. Kamu bisa membatalkan lewat link reservasi sampai ${cancel} sebelum jamnya.`,
  termsNoCancelWindow: (duration: string) => `Tempat disiapkan selama ${duration}. Kamu bisa membatalkan lewat link reservasi sampai jam reservasinya.`,
  pickTime: "Pilih jam dulu",
  submit: (time: string) => `Pesan meja jam ${time}`,
  sending: "Memesan…",
  errors: {
    unavailable: "Jam itu baru saja penuh. Pilih jam lain.",
    disabled: "Cabang ini baru saja berhenti menerima reservasi online.",
    invalid_input: "Ada isian yang belum benar. Periksa lagi lalu kirim.",
    rate_limited: "Terlalu banyak percobaan dari jaringan ini. Coba lagi sebentar lagi.",
    not_found: "Cabang tidak ditemukan.",
    network: "Koneksi terputus. Reservasi belum pasti terkirim. Tekan pesan lagi, reservasi tidak akan dobel.",
    other: "Reservasi belum terkirim. Coba lagi.",
  } as Record<string, string>,
  bookedTitle: "Reservasi tercatat",
  bookedBody: "Simpan link halaman ini. Hanya lewat link ini kamu bisa melihat atau membatalkan reservasi.",
  ticketTitle: "Reservasimu",
  status: { booked: "Terpesan", arrived: "Sudah datang", no_show: "Tidak datang", cancelled: "Dibatalkan" } as Record<string, string>,
  store: "Cabang",
  date: "Tanggal",
  time: "Jam",
  party: "Jumlah orang",
  name: "Atas nama",
  phone: "Nomor HP",
  table: "Meja",
  copyLink: "Salin link reservasi",
  copied: "Link tersalin",
  cancelUntil: (deadline: string) => `Bisa dibatalkan sampai ${deadline}.`,
  cancelClosed: "Batas pembatalan sudah lewat. Untuk mengubah reservasi, hubungi cabang.",
  cancel: "Batalkan reservasi",
  confirmCancel: "Ya, batalkan",
  keep: "Tidak jadi",
  cancelling: "Membatalkan…",
  cancelled: "Reservasi dibatalkan. Tempatnya dilepas untuk tamu lain.",
  cancelErrors: {
    too_late: "Batas pembatalan sudah lewat. Hubungi cabang langsung.",
    not_cancellable: "Cabang sudah mencatat reservasi ini, jadi tidak bisa dibatalkan dari sini.",
    rate_limited: "Terlalu banyak percobaan dari jaringan ini. Coba lagi sebentar lagi.",
    not_found: NOT_FOUND_ID,
    other: "Pembatalan belum terkirim. Coba lagi.",
  } as Record<string, string>,
  newReservation: "Buat reservasi lain",
  notFoundTitle: NOT_FOUND_ID,
  notFoundBody: "Periksa lagi link reservasimu. Mungkin ada bagian yang terpotong atau berubah.",
  makeReservation: "Buat reservasi",
};

export type ReservationCopy = typeof id;

const en: ReservationCopy = {
  menuLink: "Book a table",
  title: "Book a table",
  backToMenu: "Back to menu",
  closedTitle: "Not taking bookings",
  closedBody: "This store does not take online bookings yet. Contact the store to book a table.",
  partyHeading: "How many people?",
  people: (count) => (count === 1 ? "1 person" : `${count} people`),
  fewer: "Fewer people",
  more: "More people",
  partyLimit: (max) => `Online bookings take up to ${max} people. For a larger group, contact the store.`,
  dateHeading: "Date",
  datesLabel: "Choose a date",
  today: "Today",
  tomorrow: "Tomorrow",
  closed: "Closed",
  timeHeading: "Time",
  timesLabel: "Choose a time",
  full: "Full",
  loadingTimes: "Loading times…",
  noTimes: "No time can be booked on this date. Try another date.",
  noDates: "The store has not opened booking times yet.",
  refusedDate: "That date cannot be booked. Choose a date above.",
  refusedParty: (max) => `Online bookings take up to ${max} people.`,
  detailsHeading: "Booking name",
  nameLabel: "Name",
  namePlaceholder: "Name for the booking",
  phoneLabel: "Phone number",
  phonePlaceholder: "e.g. 0812…",
  phoneHint: "The store uses this number if it needs to reach you.",
  phoneInvalid: "That phone number doesn't look right. Example: 0812 3456 7890.",
  nameMissing: "Enter a name for the booking.",
  terms: (duration, cancel) => `Your seats are kept for ${duration}. You can cancel from the booking link until ${cancel} before the time.`,
  termsNoCancelWindow: (duration) => `Your seats are kept for ${duration}. You can cancel from the booking link until the booking time.`,
  pickTime: "Choose a time first",
  submit: (time) => `Book a table at ${time}`,
  sending: "Booking…",
  errors: {
    unavailable: "That time just filled up. Choose another time.",
    disabled: "This store just stopped taking online bookings.",
    invalid_input: "Something in the form isn't right. Check it and send again.",
    rate_limited: "Too many attempts from this network. Try again shortly.",
    not_found: "Store not found.",
    network: "The connection dropped. Your booking may not have been sent. Press book again; it won't be booked twice.",
    other: "Your booking wasn't sent. Try again.",
  },
  bookedTitle: "Booking confirmed",
  bookedBody: "Keep the link to this page. It is the only way to see or cancel your booking.",
  ticketTitle: "Your booking",
  status: { booked: "Booked", arrived: "Arrived", no_show: "No-show", cancelled: "Cancelled" },
  store: "Store",
  date: "Date",
  time: "Time",
  party: "People",
  name: "Name",
  phone: "Phone",
  table: "Table",
  copyLink: "Copy booking link",
  copied: "Link copied",
  cancelUntil: (deadline) => `You can cancel until ${deadline}.`,
  cancelClosed: "The cancellation deadline has passed. Contact the store to change your booking.",
  cancel: "Cancel booking",
  confirmCancel: "Yes, cancel",
  keep: "Keep it",
  cancelling: "Cancelling…",
  cancelled: "Booking cancelled. The seats are free for other guests.",
  cancelErrors: {
    too_late: "The cancellation deadline has passed. Contact the store.",
    not_cancellable: "The store has already recorded this booking, so it can't be cancelled here.",
    rate_limited: "Too many attempts from this network. Try again shortly.",
    not_found: NOT_FOUND_EN,
    other: "The cancellation wasn't sent. Try again.",
  },
  newReservation: "Make another booking",
  notFoundTitle: NOT_FOUND_EN,
  notFoundBody: "Check your booking link again. Part of it may be cut off or changed.",
  makeReservation: "Book a table",
};

export function reservationCopy(locale: Locale): ReservationCopy {
  return locale === "en" ? en : id;
}

/** "1 jam 30 menit" / "1 hr 30 min". */
export function formatMinutes(total: number, locale: Locale): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  const parts =
    locale === "en"
      ? [hours ? `${hours} hr` : "", minutes ? `${minutes} min` : ""]
      : [hours ? `${hours} jam` : "", minutes ? `${minutes} menit` : ""];
  return parts.filter(Boolean).join(" ");
}

const intlLocale = (locale: Locale) => (locale === "en" ? "en-GB" : "id-ID");

/** A local date (YYYY-MM-DD) as "Rab, 7 Okt" without moving the day. */
export function formatDay(date: string, locale: Locale, style: "short" | "long" = "short"): string {
  const [y, m, d] = date.split("-").map(Number);
  const options: Intl.DateTimeFormatOptions =
    style === "long"
      ? { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }
      : { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" };
  return new Intl.DateTimeFormat(intlLocale(locale), options).format(new Date(Date.UTC(y, m - 1, d)));
}

/** A local date split for a date chip: "Rab" and "7 Okt". */
export function dayParts(date: string, locale: Locale): { weekday: string; dayMonth: string } {
  const [y, m, d] = date.split("-").map(Number);
  const at = new Date(Date.UTC(y, m - 1, d));
  return {
    weekday: new Intl.DateTimeFormat(intlLocale(locale), { weekday: "short", timeZone: "UTC" }).format(at),
    dayMonth: new Intl.DateTimeFormat(intlLocale(locale), { day: "numeric", month: "short", timeZone: "UTC" }).format(at),
  };
}

/** An instant at the store as "7 Okt, 17.00". */
export function formatStoreTime(iso: string, timeZone: string, locale: Locale): string {
  return new Intl.DateTimeFormat(intlLocale(locale), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(
    new Date(iso),
  );
}
