import type { ProductSlug, SiteLocale } from "./routes";

/**
 * Copy for Servana's public site, in Indonesian and English. Every claim here describes something
 * Servana does today or is marked `soon`. There are no customer counts, percentages or testimonials:
 * add them only with a real source (docs/CONTENT_STANDARDS.md). When an integration goes live, flip
 * its `status` in `integrations` below; the home page, product pages and integrations page all read it.
 */

type Availability = "available" | "soon";

interface Feature {
  title: string;
  body: string;
}

export interface ProductCopy {
  name: string;
  /** One line under the name on cards and in the menu. */
  tagline: string;
  status: Availability;
  heroTitle: string;
  heroBody: string;
  /** How this product brings in more sales, shown first on its page. */
  salesTitle: string;
  sales: Feature[];
  featuresTitle: string;
  features: Feature[];
  pairsWith: ProductSlug[];
}

type CompareCell = "yes" | "depends" | "no" | "soon";

/** Builds one comparison row; a misspelt cell fails the type check. */
const row = (...cells: CompareCell[]): CompareCell[] => cells;

export type IntegrationCategory = "payment" | "printer" | "messaging";

export interface Integration {
  name: string;
  category: IntegrationCategory;
  status: Availability;
  detail: Record<SiteLocale, string>;
}

export const integrations: Integration[] = [
  {
    name: "QRIS",
    category: "payment",
    status: "soon",
    detail: {
      id: "Tamu membayar online di paket Emas, lewat payment gateway yang dipilih restoran.",
      en: "Guests pay online on Gold, through the payment gateway the restaurant chooses.",
    },
  },
  {
    name: "ESC/POS",
    category: "printer",
    status: "available",
    detail: {
      id: "Printer thermal lewat LAN, Bluetooth, atau USB.",
      en: "Thermal printers over LAN, Bluetooth or USB.",
    },
  },
  {
    name: "Epson",
    category: "printer",
    status: "available",
    detail: {
      id: "Printer Epson lewat LAN, Bluetooth, atau USB.",
      en: "Epson printers over LAN, Bluetooth or USB.",
    },
  },
  {
    name: "Star",
    category: "printer",
    status: "available",
    detail: { id: "Printer struk Star Micronics.", en: "Star Micronics receipt printers." },
  },
  {
    name: "Sunmi",
    category: "printer",
    status: "available",
    detail: { id: "Printer bawaan perangkat kasir Sunmi.", en: "The printer built into Sunmi cashier devices." },
  },
  {
    name: "iMin",
    category: "printer",
    status: "available",
    detail: { id: "Printer bawaan perangkat kasir iMin.", en: "The printer built into iMin cashier devices." },
  },
  {
    name: "WhatsApp",
    category: "messaging",
    status: "available",
    detail: {
      id: "Pesan CRM dan kode verifikasi ke nomor tamu yang sudah setuju.",
      en: "CRM messages and verification codes to guests who opted in.",
    },
  },
  {
    name: "Email",
    category: "messaging",
    status: "available",
    detail: {
      id: "Pesan CRM ke tamu yang mendaftarkan email dan sudah setuju.",
      en: "CRM messages to guests who gave an email and opted in.",
    },
  },
];

const productsId: Record<ProductSlug, ProductCopy> = {
  order: {
    name: "Servana Order",
    tagline: "Menu QR, pesan dari meja, bawa pulang, dan e-menu",
    status: "available",
    heroTitle: "Tamu memesan dari meja tanpa menunggu pelayan.",
    heroBody:
      "Tamu memindai QR di meja, lalu memesan dari ponselnya. Tanpa aplikasi dan tanpa akun. Menu tampil dengan brand restoran Anda.",
    salesTitle: "Dari mana tambahan penjualannya",
    sales: [
      {
        title: "Pesanan masuk saat jam ramai",
        body: "Tamu memesan begitu duduk dan bisa memesan lagi dari meja yang sama.",
      },
      {
        title: "Rekomendasi di bagian atas menu",
        body: "Menu pilihan Anda tampil pertama, dengan foto besar dan tombol tambah.",
      },
      {
        title: "Saran di keranjang",
        body: "Keranjang menawarkan menu yang cocok, misalnya minuman untuk makanan yang dipilih.",
      },
      {
        title: "Pilihan tambahan dengan harga yang jelas",
        body: "Ukuran, topping, dan level pedas tampil dengan harganya.",
      },
    ],
    featuresTitle: "Yang ada di Servana Order",
    features: [
      { title: "QR per meja", body: "Setiap meja punya QR sendiri, jadi pesanan tiba di kasir dengan nomor mejanya." },
      { title: "Makan di sini atau bawa pulang", body: "Tamu memilih cara pesan di awal, dan bisa menggantinya di keranjang." },
      { title: "E-menu", body: "Toko yang belum menerima pesanan online bisa menampilkan menu saja, lengkap dengan harga dan foto." },
      { title: "Pilihan menu bertingkat", body: "Aturan wajib, minimal, dan maksimal dicek ulang di server sebelum pesanan dibuat." },
      { title: "Bayar di kasir atau open bill", body: "Setiap toko memilih cara bayarnya. Bayar online lewat payment gateway menyusul." },
      { title: "Status pesanan", body: "Setelah memesan, tamu melihat nomor pesanan dan statusnya di layar yang sama." },
      { title: "Bahasa Indonesia dan English", body: "Tamu mengganti bahasa dengan satu ketuk." },
      { title: "Jam buka dan menu habis", body: "Saat toko tutup, dijeda, atau menu habis, tamu langsung melihatnya dan tidak bisa memesan yang tidak tersedia." },
    ],
    pairsWith: ["studio", "counter", "crm"],
  },
  kiosk: {
    name: "Servana Kiosk",
    tagline: "Layar pesan mandiri di toko",
    status: "soon",
    heroTitle: "Antrean di kasir berpindah ke layar pesan mandiri.",
    heroBody:
      "Servana Kiosk memakai menu, harga, dan pilihan tambahan yang sama dengan Servana Order. Tamu memesan sendiri di layar sentuh, lalu pesanannya masuk ke kasir dan dapur.",
    salesTitle: "Dari mana tambahan penjualannya",
    sales: [
      {
        title: "Lebih banyak tamu dilayani di jam ramai",
        body: "Beberapa tamu bisa memesan bersamaan di beberapa kiosk, sementara kasir fokus menerima pembayaran dan menyerahkan pesanan.",
      },
      {
        title: "Rekomendasi yang sama di setiap pesanan",
        body: "Kiosk menampilkan rekomendasi dan saran tambahan yang Anda atur di Servana Studio, tanpa bergantung pada ingatan staf.",
      },
      {
        title: "Member dikenali di kiosk",
        body: "Tamu menunjukkan QR member dari ponselnya untuk mengumpulkan poin dan memakai voucher.",
      },
    ],
    featuresTitle: "Yang direncanakan untuk Servana Kiosk",
    features: [
      { title: "Satu menu untuk semua kanal", body: "Kiosk membaca menu dari Servana Studio, sama seperti QR dan kasir." },
      { title: "Layar bersama yang aman", body: "Sesi tamu berakhir setelah bayar, batal, atau 60 detik tanpa sentuhan, dan data pribadi disamarkan." },
      { title: "QR member yang berganti", body: "QR member berlaku singkat dan hanya sekali pakai, jadi tidak bisa difoto lalu dipakai orang lain." },
      { title: "Terdaftar sebagai perangkat toko", body: "Setiap kiosk dipasangkan ke tokonya dari Servana Studio." },
    ],
    pairsWith: ["order", "studio", "crm"],
  },
  counter: {
    name: "Servana Counter",
    tagline: "Aplikasi kasir Android dengan printer",
    status: "available",
    heroTitle: "Kasir menerima pesanan dari QR dan meja kasir di satu layar.",
    heroBody:
      "Counter berjalan di tablet atau perangkat kasir Android. Pesanan tamu muncul, tiket dapur tercetak, dan kasir tetap bisa mencatat pesanan sendiri.",
    salesTitle: "Dari mana tambahan penjualannya",
    sales: [
      {
        title: "Tidak ada pesanan yang terlewat",
        body: "Pesanan dari QR muncul di Counter dan tiket dapur tercetak otomatis.",
      },
      {
        title: "Meja cepat kosong untuk tamu berikutnya",
        body: "Kasir melihat meja yang terbuka, menutup tagihan, dan mencetak QR meja dari layar yang sama.",
      },
      {
        title: "Poin untuk pesanan di kasir juga",
        body: "Kasir mencatat nomor ponsel tamu saat bayar, jadi pesanan di kasir masuk ke CRM.",
      },
    ],
    featuresTitle: "Yang ada di Servana Counter",
    features: [
      { title: "Pesanan masuk secara langsung", body: "Pesanan baru datang lewat koneksi langsung. Jika koneksi putus, Counter memeriksa ulang secara berkala." },
      { title: "Kasir dan meja", body: "Catat pesanan, buka dan tutup meja, dan terima pembayaran tunai." },
      { title: "Shift kasir", body: "Buka dan tutup shift dengan catatan kas masuk dan keluar." },
      { title: "Struk dan tiket dapur", body: "Setiap printer bisa mencetak struk tamu, tiket dapur, atau keduanya." },
      { title: "Desain struk sendiri", body: "Logo, teks, dan susunan struk diatur di Servana Studio." },
      { title: "Banyak jenis printer", body: "Printer ESC/POS lewat LAN, Bluetooth, atau USB, serta Epson, Star, Sunmi, dan iMin." },
      { title: "Dipasangkan di aplikasi", body: "Pemilik atau manajer masuk di perangkat, memilih toko, dan perangkat langsung terpasang. Tanpa kode." },
    ],
    pairsWith: ["order", "studio", "crm"],
  },
  studio: {
    name: "Servana Studio",
    tagline: "Menu, toko, brand, dan staf dalam satu tempat",
    status: "available",
    heroTitle: "Ubah menu sekali, berlaku di QR dan kasir.",
    heroBody:
      "Pemilik dan admin mengatur menu, harga, jam buka, cara bayar, brand, staf, dan perangkat tiap toko.",
    salesTitle: "Dari mana tambahan penjualannya",
    sales: [
      {
        title: "Menu baru tayang hari ini",
        body: "Unggah foto atau PDF menu lama. AI membuat drafnya, Anda memeriksa lalu menerbitkan.",
      },
      {
        title: "Menu yang ingin dijual ada di depan",
        body: "Pilih menu rekomendasi dan urutan kategori. Perubahan langsung tampil di menu tamu.",
      },
      {
        title: "Menu habis tidak menjadi keluhan",
        body: "Tandai menu habis atau jeda toko, dan tamu tidak bisa memesannya lagi.",
      },
    ],
    featuresTitle: "Yang ada di Servana Studio",
    features: [
      { title: "Menu per toko", body: "Kategori, menu, harga, foto, dan ketersediaan diatur untuk setiap toko." },
      { title: "Pilihan tambahan bertingkat", body: "Ukuran, topping, dan pilihan di dalam pilihan, dengan aturan wajib, minimal, dan maksimal." },
      { title: "Impor menu dengan AI", body: "Foto atau PDF menu dibaca menjadi draf yang Anda periksa sebelum terbit." },
      { title: "Brand restoran", body: "Warna, logo, nama, font, dan media sosial tampil di menu tamu dan struk." },
      { title: "Pengaturan toko", body: "Jam buka, cara pesan, cara bayar, batas waktu bayar, pajak, dan biaya layanan beserta urutan hitungnya." },
      { title: "QR meja", body: "Buat dan cetak QR untuk setiap meja." },
      { title: "Staf dan peran", body: "Undang staf dengan email. Setiap peran hanya melihat yang perlu." },
      { title: "Perangkat dan printer", body: "Pasangkan perangkat Counter dan atur printer mana mencetak apa." },
    ],
    pairsWith: ["order", "counter", "crm"],
  },
  crm: {
    name: "Servana CRM",
    tagline: "Member, poin, voucher, dan pesan ke tamu",
    status: "available",
    heroTitle: "Tamu yang sudah datang sekali diajak kembali.",
    heroBody:
      "CRM mengenali tamu dari nomor ponselnya di setiap pesanan, dari QR maupun kasir. Anda mengatur poin, tier, dan voucher, lalu mengirim pesan ke kelompok tamu yang tepat.",
    salesTitle: "Dari mana tambahan penjualannya",
    sales: [
      {
        title: "Kunjungan berulang",
        body: "Poin dan tier memberi tamu alasan untuk memesan lagi di restoran Anda.",
      },
      {
        title: "Voucher untuk tamu yang lama tidak datang",
        body: "Buat segmen dengan aturan seperti \"tidak order selama 30 hari\", lalu kirim voucher hanya ke tamu di dalamnya.",
      },
      {
        title: "Rekomendasi per tamu",
        body: "Aturan yang Anda buat menyarankan menu ke tamu yang cocok.",
      },
    ],
    featuresTitle: "Yang ada di Servana CRM",
    features: [
      { title: "Profil tamu", body: "Riwayat pesanan, poin, tier, dan voucher untuk setiap tamu, dikenali dari nomor ponsel." },
      { title: "Program poin dan tier", body: "Atur berapa poin per belanja, kapan poin kedaluwarsa, dan syarat naik tier." },
      { title: "Voucher", body: "Buat voucher dengan kuota, masa berlaku, dan syarat pemakaian." },
      { title: "Segmen", body: "Kelompokkan tamu berdasarkan kunjungan, belanja, atau tier." },
      { title: "Pesan ke tamu", body: "Kirim pesan ke segmen lewat WhatsApp atau email, hanya ke tamu yang sudah setuju." },
      { title: "Rekomendasi", body: "Saran menu untuk setiap tamu, dengan aturan bisnis yang Anda tentukan." },
    ],
    pairsWith: ["order", "counter", "studio"],
  },
};

const productsEn: Record<ProductSlug, ProductCopy> = {
  order: {
    name: "Servana Order",
    tagline: "QR menus, table ordering, takeaway and e-menu",
    status: "available",
    heroTitle: "Guests order from the table without waiting for a server.",
    heroBody:
      "Guests scan the QR code on the table and order from their own phone. No app and no account. The menu carries your restaurant's brand.",
    salesTitle: "Where the extra sales come from",
    sales: [
      {
        title: "Orders keep coming at peak hours",
        body: "Guests don't wait for someone to bring a menu. They order as soon as they sit down, and can order again from the same table whenever they like.",
      },
      {
        title: "Recommendations at the top of the menu",
        body: "You pick the dishes to feature in Servana Studio. They show first, with a large photo and a one-tap add button.",
      },
      {
        title: "Suggestions in the cart",
        body: "Before paying, the cart shows dishes that go well with the order, such as a drink for the food already picked.",
      },
      {
        title: "Add-ons with clear prices",
        body: "Sizes, toppings and spice levels show their price. Guests see the total before adding to the cart.",
      },
    ],
    featuresTitle: "What's in Servana Order",
    features: [
      { title: "A QR code per table", body: "Each table has its own code, so orders reach the counter with the table number." },
      { title: "Dine in or takeaway", body: "Guests pick how they're eating up front and can switch in the cart." },
      { title: "E-menu", body: "Stores not yet taking online orders can show the menu only, with prices and photos." },
      { title: "Multi-level customizations", body: "Required, minimum and maximum rules are checked again on the server before the order is created." },
      { title: "Pay at the counter or open bill", body: "Each store chooses how guests pay. Online payment through a payment gateway is coming." },
      { title: "Order status", body: "After ordering, guests see their order number and its status on the same screen." },
      { title: "Indonesian and English", body: "Guests switch language with one tap." },
      { title: "Opening hours and sold-out dishes", body: "When the store is closed, paused or a dish is sold out, guests see it straight away and can't order it." },
    ],
    pairsWith: ["studio", "counter", "crm"],
  },
  kiosk: {
    name: "Servana Kiosk",
    tagline: "Self-order screens in store",
    status: "soon",
    heroTitle: "The counter queue moves to self-order screens.",
    heroBody:
      "Servana Kiosk uses the same menu, prices and add-ons as Servana Order. Guests order on a touch screen, and the order goes to the counter and the kitchen.",
    salesTitle: "Where the extra sales come from",
    sales: [
      {
        title: "More guests served at peak hours",
        body: "Several guests order at once on several kiosks, while the cashier takes payments and hands over orders.",
      },
      {
        title: "The same recommendations on every order",
        body: "Kiosks show the recommendations and add-on suggestions you set in Servana Studio, without relying on staff to remember them.",
      },
      {
        title: "Members recognised at the kiosk",
        body: "Guests show the member QR code on their phone to collect points and use vouchers.",
      },
    ],
    featuresTitle: "Planned for Servana Kiosk",
    features: [
      { title: "One menu for every channel", body: "Kiosks read the menu from Servana Studio, like QR ordering and the counter." },
      { title: "A safe shared screen", body: "A guest's session ends after paying, cancelling or 60 seconds without a touch, and personal data is masked." },
      { title: "Rotating member QR codes", body: "Member codes are short-lived and single-use, so a photo of one can't be reused by someone else." },
      { title: "Registered as a store device", body: "Each kiosk is paired to its store from Servana Studio." },
    ],
    pairsWith: ["order", "studio", "crm"],
  },
  counter: {
    name: "Servana Counter",
    tagline: "Android cashier app with printing",
    status: "available",
    heroTitle: "Orders from QR and the counter on one screen.",
    heroBody:
      "Counter runs on Android tablets and cashier devices. Guest orders appear, kitchen tickets print, and cashiers can still take orders themselves.",
    salesTitle: "Where the extra sales come from",
    sales: [
      {
        title: "No missed orders",
        body: "QR orders appear in Counter and kitchen tickets print automatically.",
      },
      {
        title: "Tables free up faster",
        body: "Cashiers see open tables, close bills and print table QR codes from the same screen.",
      },
      {
        title: "Points for counter orders too",
        body: "Cashiers record the guest's phone number at payment, so counter orders reach the CRM.",
      },
    ],
    featuresTitle: "What's in Servana Counter",
    features: [
      { title: "Live incoming orders", body: "New orders arrive over a live connection. If it drops, Counter checks again at regular intervals." },
      { title: "Point of sale and tables", body: "Take orders, open and close tables, and accept cash." },
      { title: "Cashier shifts", body: "Open and close shifts with cash-in and cash-out records." },
      { title: "Receipts and kitchen tickets", body: "Each printer prints guest receipts, kitchen tickets or both." },
      { title: "Your own receipt design", body: "Logo, text and layout are set in Servana Studio." },
      { title: "Many printer types", body: "ESC/POS printers over LAN, Bluetooth or USB, plus Epson, Star, Sunmi and iMin." },
      { title: "Paired in the app", body: "An owner or manager signs in on the device, picks the store, and the device is paired. No code." },
    ],
    pairsWith: ["order", "studio", "crm"],
  },
  studio: {
    name: "Servana Studio",
    tagline: "Menu, stores, brand and staff in one place",
    status: "available",
    heroTitle: "Change the menu once. It updates on QR and the counter.",
    heroBody:
      "Owners and admins set the menu, prices, opening hours, payment options, brand, staff and devices for each store.",
    salesTitle: "Where the extra sales come from",
    sales: [
      {
        title: "A new menu live today",
        body: "Upload photos or a PDF of your menu. AI makes a draft, you check it and publish.",
      },
      {
        title: "The dishes you want to sell up front",
        body: "Pick featured dishes and the order of categories. Changes show on the guest menu straight away.",
      },
      {
        title: "Sold-out dishes stop causing complaints",
        body: "Mark a dish sold out or pause the store, and guests can no longer order it.",
      },
    ],
    featuresTitle: "What's in Servana Studio",
    features: [
      { title: "A menu per store", body: "Categories, dishes, prices, photos and availability are set for each store." },
      { title: "Multi-level customizations", body: "Sizes, toppings and options within options, with required, minimum and maximum rules." },
      { title: "AI menu import", body: "Menu photos or PDFs become a draft you check before it goes live." },
      { title: "Your brand", body: "Colours, logo, name, font and social links show on the guest menu and receipts." },
      { title: "Store settings", body: "Opening hours, ordering modes, payment options, payment time limit, tax and service charge, and the order they're calculated in." },
      { title: "Table QR codes", body: "Create and print a QR code for every table." },
      { title: "Staff and roles", body: "Invite staff by email. Each role sees only what it needs." },
      { title: "Devices and printers", body: "Pair Counter devices and choose which printer prints what." },
    ],
    pairsWith: ["order", "counter", "crm"],
  },
  crm: {
    name: "Servana CRM",
    tagline: "Members, points, vouchers and guest messages",
    status: "available",
    heroTitle: "Bring back guests who came once.",
    heroBody:
      "CRM recognises guests by phone number on every order, from QR or the counter. You set points, tiers and vouchers, then message the right group of guests.",
    salesTitle: "Where the extra sales come from",
    sales: [
      {
        title: "Repeat visits",
        body: "Points and tiers give guests a reason to order from you again.",
      },
      {
        title: "Vouchers for guests who haven't been back",
        body: "Build a segment with a rule such as \"no order in 30 days\", then send a voucher to just those guests.",
      },
      {
        title: "Recommendations per guest",
        body: "Rules you set suggest dishes to the guests they fit.",
      },
    ],
    featuresTitle: "What's in Servana CRM",
    features: [
      { title: "Guest profiles", body: "Order history, points, tier and vouchers for each guest, recognised by phone number." },
      { title: "Points and tiers", body: "Set points per spend, when points expire and what it takes to move up a tier." },
      { title: "Vouchers", body: "Create vouchers with a quota, validity period and conditions." },
      { title: "Segments", body: "Group guests by visits, spend or tier." },
      { title: "Guest messages", body: "Message a segment by WhatsApp or email, only guests who opted in." },
      { title: "Recommendations", body: "Dish suggestions for each guest, within business rules you set." },
    ],
    pairsWith: ["order", "counter", "studio"],
  },
};

export const products: Record<SiteLocale, Record<ProductSlug, ProductCopy>> = { id: productsId, en: productsEn };

const siteId = {
  htmlLang: "id",
  switchTo: "English",
  switchToLabel: "Baca dalam bahasa Inggris",
  skipToContent: "Langsung ke isi",
  nav: {
    label: "Navigasi utama",
    products: "Produk",
    integrations: "Integrasi",
    faq: "Tanya jawab",
    demo: "Jadwalkan demo",
    openMenu: "Buka menu",
    closeMenu: "Tutup menu",
    home: "Servana, ke beranda",
  },
  status: { available: "Tersedia", soon: "Segera" } satisfies Record<Availability, string>,
  whatsapp: {
    cta: "Chat di WhatsApp",
    ctaStart: "Mulai sekarang",
    ctaContact: "Buka WhatsApp",
    float: "Chat dengan Servana di WhatsApp",
    reassurance: "Ngobrol dulu. Tidak perlu isi formulir.",
    orForm: "Isi formulir demo",
    opensNewTab: "(membuka WhatsApp)",
    message: {
      home: "Halo Servana, saya ingin tahu bagaimana Servana bisa menambah penjualan restoran saya.",
      integrations: "Halo Servana, saya ingin tanya soal integrasi Servana dengan sistem restoran saya.",
      demo: "Halo Servana, saya ingin menjadwalkan demo.",
      pricing: (plan: string) => `Halo Servana, saya tertarik dengan paket ${plan} untuk restoran saya.`,
      product: (name: string) => `Halo Servana, saya tertarik dengan ${name} untuk restoran saya.`,
    },
  },
  home: {
    metaTitle: "Servana: sistem pemesanan yang menaikkan penjualan restoran",
    metaDescription: "Menu QR, aplikasi kasir, dan CRM dalam satu sistem. Tamu memesan sendiri, dapur menerima tiket, tamu diajak kembali.",
    eyebrow: "Sistem pemesanan untuk restoran",
    title: "Lebih banyak pesanan dari setiap meja.",
    body: "Tamu memesan sendiri dari ponsel. Dapur menerima tiketnya tanpa ditulis ulang. Tamu yang pernah datang diajak kembali dengan poin dan voucher.",
    primaryCta: "Lihat cara kerjanya",
    proof: ["Tanpa unduh aplikasi", "Bahasa Indonesia dan English", "Jalan dengan printer thermal umum"],
    heroCards: {
      order: "Pesanan baru · Meja 12",
      orderItems: "2 menu",
      printed: "Tiket dapur tercetak",
      points: "+45 poin",
      member: "Member Gold",
    },
    salesEyebrow: "Di mana penjualan bocor",
    salesTitle: "Empat kebocoran penjualan yang Servana tutup",
    sales: [
      { title: "Tamu tidak menunggu untuk memesan", body: "Tamu memindai QR dan memesan sendiri, bahkan saat ramai." },
      { title: "Setiap pesanan bisa bertambah", body: "Rekomendasi dan saran di keranjang menawarkan menu yang mungkin terlewat." },
      { title: "Tamu datang lagi", body: "Poin dan voucher mengajak tamu yang lama tidak datang kembali." },
      { title: "Menu selalu sesuai dapur", body: "Menu habis atau harga berubah di Studio, langsung berlaku di QR dan kasir." },
    ],
    strengthsEyebrow: "Sudah ada",
    strengthsTitle: "Yang sudah bisa dipakai hari ini",
    strengths: [
      { title: "Tamu pesan sendiri", body: "Pindai QR, pilih menu, kirim. Tanpa aplikasi dan tanpa akun." },
      { title: "Tamu kembali lagi", body: "Poin, tier, stempel, dan voucher, plus undangan ulasan Google untuk tamu yang puas." },
      { title: "Kabar ke tamu yang setuju", body: "Struk dan promo lewat WhatsApp atau email, hanya ke tamu yang setuju." },
      { title: "Angka usaha terlihat", body: "Food cost, laba rugi per cabang, dan ringkasan harian di WhatsApp pemilik." },
      { title: "Kasir lebih tenang", body: "Counter di Android mencetak tiket dapur dan mencatat tunai, EDC, dan QRIS." },
      { title: "Cepat mulai", body: "Impor menu dari foto atau PDF, uji dengan pesanan percobaan, salin ke banyak cabang." },
    ],
    roadmapEyebrow: "Berikutnya",
    roadmapTitle: "Sedang kami siapkan",
    roadmapBody: "Belum bisa dipakai. Urutannya bisa berubah.",
    roadmapSoon: [
      { title: "Pesan lewat chat WhatsApp", body: "Tamu menulis pesanan, lalu membalas BENAR untuk mengonfirmasi." },
      { title: "Pesanan bebas dibaca AI", body: "Kalimat tamu dicocokkan ke menu. Yang tidak jelas ditanyakan, tidak ditebak." },
      { title: "Rekonsiliasi QRIS", body: "Pembayaran online dicocokkan dengan dana yang masuk." },
      { title: "Edit massal dan tema", body: "Ubah banyak harga sekaligus dan mulai dari tema sesuai jenis usaha." },
      { title: "Laporan PB1", body: "Rekap pajak siap untuk akuntan." },
      { title: "Servana Kiosk", body: "Layar pesan mandiri di toko dengan menu yang sama." },
    ],
    compareEyebrow: "Dibandingkan dengan yang lain",
    compareTitle: "Servana dibanding alat yang biasa dipakai restoran",
    compareBody: "Kami membandingkan jenis alat, bukan merek. \"Tergantung produk\" berarti sebagian punya, sebagian tidak. Tanyakan ke penyedianya sebelum memilih.",
    compareFeature: "Fitur",
    compareColumns: ["Servana", "Aplikasi kasir umum", "Aplikasi QR order saja"],
    compareLegend: { yes: "Ada", depends: "Tergantung produk", no: "Biasanya tidak ada", soon: "Segera" },
    compareRows: [
      { label: "Menu QR tanpa unduh aplikasi", cells: row("yes", "depends", "yes") },
      { label: "Kasir Android dan tiket dapur", cells: row("yes", "yes", "no") },
      { label: "Poin, stempel, dan voucher", cells: row("yes", "depends", "depends") },
      { label: "Promo dan struk lewat WhatsApp atau email", cells: row("yes", "depends", "depends") },
      { label: "Food cost, laba rugi, dan peringatan kasir", cells: row("yes", "depends", "no") },
      { label: "Bayar online (paket Emas)", cells: row("soon", "depends", "depends") },
      { label: "Tamu memesan lewat obrolan WhatsApp", cells: row("soon", "depends", "depends") },
    ],
    compareNote: "Kolom Servana: fitur yang berjalan per 6 November 2026. Kolom lain: gambaran umum dari halaman resmi penyedia.",
    pricingEyebrow: "Harga",
    pricingTitle: "Dua paket, harganya jelas",
    pricingBody: "Mulai gratis dengan Silver. Pindah ke Emas saat Anda ingin tamu membayar online.",
    pricingPlans: [
      {
        name: "Silver",
        price: "Gratis",
        unit: "tanpa biaya bulanan",
        blurb: "Tamu memesan dari QR, lalu membayar di kasir.",
        features: ["E-menu, pesan dari meja, dan bawa pulang", "Bayar di kasir atau open bill", "Counter di Android dengan tiket dapur", "Menu dan toko diatur di Studio"],
        cta: "Mulai dengan Silver",
      },
      {
        name: "Emas",
        price: "Rp199.000",
        unit: "per toko per bulan",
        blurb: "Semua isi Silver, ditambah bayar online dan alat untuk mengajak tamu kembali.",
        features: ["Tamu membayar online lewat QRIS dan kanal yang diaktifkan restoran", "Poin, voucher, dan promo lewat WhatsApp atau email", "Food cost dan laba rugi per cabang"],
        cta: "Tanya paket Emas",
      },
    ],
    pricingFee: "Paket Emas dikenai biaya layanan 2% dari nilai pesanan yang dibayar online, ditagih bulanan bersama langganan. Pesanan tunai dan bayar di kasir tidak dikenai biaya. Biaya kanal pembayaran dari penyedia gateway dihitung terpisah.",
    payFlow: {
      eyebrow: "Dari pesan sampai makan",
      title: "Pesan, scan QR, bayar, makanan datang",
      body: "Begini alur pembayaran online di paket Emas, dari tamu memesan sampai makanan siap disantap.",
      label: "Enam tahap dari memesan sampai makanan siap",
      steps: [
        { title: "Tamu memesan", body: "Memilih menu dari ponsel dan mengirim pesanan." },
        { title: "Scan QR", body: "Tamu memindai kode QRIS untuk membayar." },
        { title: "Bayar berhasil", body: "Pembayaran lewat aplikasi bank atau dompet digital berhasil." },
        { title: "Pembayaran terkonfirmasi", body: "Servana memeriksa pembayaran langsung dari penyedia pembayaran." },
        { title: "Pesanan dibuat", body: "Pesanan masuk ke Counter dan tiket dapur tercetak." },
        { title: "Siap disantap", body: "Dapur menyiapkan, tamu menikmati makanannya." },
      ],
    },
    journeyEyebrow: "Satu kunjungan",
    journeyTitle: "Dari meja sampai tamu kembali lagi",
    journeyLabel: "Tahap kunjungan tamu",
    journey: [
      { step: "Pindai", title: "Tamu memindai QR di meja", body: "Menu terbuka di browser ponsel dengan nomor mejanya." },
      { step: "Pilih", title: "Foto dan pilihan yang jelas", body: "Foto, harga, dan pilihan tambahan terlihat sebelum memesan." },
      { step: "Tambah", title: "Keranjang menyarankan tambahan", body: "Menu yang cocok bisa ditambah dengan satu ketuk." },
      { step: "Bayar", title: "Bayar di kasir, atau online di paket Emas", body: "Tamu membayar di kasir atau lewat QRIS, lalu melihat status pembayarannya." },
      { step: "Dapur", title: "Pesanan sampai ke kasir dan dapur", body: "Counter mencetak tiket dapur, tamu melihat status pesanannya." },
      { step: "Kembali", title: "Poin hari ini, voucher minggu depan", body: "Poin kunjungan langsung tercatat di CRM." },
    ],
    productsEyebrow: "Lima produk",
    productsTitle: "Satu sistem untuk seluruh restoran",
    productsBody: "Semua produk membaca menu yang sama dari Studio. Mulai dari satu, tambah kapan saja.",
    localEyebrow: "Dibuat untuk restoran di Indonesia",
    localTitle: "Restoran Anda tetap jadi yang utama",
    local: [
      { title: "Brand Anda, bukan brand kami", body: "Warna, logo, dan font restoran tampil di menu tamu dan struk." },
      { title: "Dana tamu tidak dipotong Servana", body: "Biaya layanan Emas ditagih terpisah tiap bulan, bukan dipotong dari pembayaran tamu." },
      { title: "Rupiah dan dua bahasa", body: "Harga dalam rupiah, pajak dan biaya layanan sesuai urutan toko Anda. Tamu memilih Indonesia atau English." },
      { title: "Kasir dan dapur lewat Counter", body: "Pesanan masuk ke Counter dan tiket dapur tercetak dari sana. Tanpa POS terpisah." },
    ],
    integrationsEyebrow: "Terhubung",
    integrationsTitle: "Bekerja dengan alat yang sudah Anda pakai",
    integrationsCta: "Lihat semua integrasi",
    startEyebrow: "Cara mulai",
    startTitle: "Tiga langkah sampai QR pertama di meja",
    start: [
      { title: "Sapa kami", body: "Sebutkan jumlah toko dan cara tamu memesan sekarang." },
      { title: "Lihat demonya", body: "Kami peragakan alurnya, lalu memilih produk yang cocok." },
      { title: "Menu tayang", body: "Unggah foto atau PDF menu, periksa drafnya, cetak QR tiap meja." },
    ],
    contactEyebrow: "Ngobrol dengan kami",
    contactTitle: "Ceritakan restoran Anda.",
    contactBody: "Chat di WhatsApp, atau isi formulir singkat. Pesan Anda sudah tertulis saat WhatsApp terbuka.",
    contactPoints: ["Tidak perlu membuat akun", "Tanyakan harga untuk jumlah toko Anda"],
    contactFormTitle: "Formulir singkat",
    faqEyebrow: "Sebelum mulai",
    faqTitle: "Pertanyaan yang sering muncul",
    faq: [
      { q: "Apakah tamu perlu mengunduh aplikasi?", a: "Tidak. Servana Order berjalan di browser ponsel." },
      { q: "Bagaimana tamu membayar?", a: "Paket Silver: bayar di kasir atau open bill. Paket Emas menambah bayar online lewat QRIS dan kanal yang diaktifkan restoran." },
      { q: "Apakah saya perlu POS lain untuk menerima pesanan?", a: "Tidak. Pesanan masuk ke Servana Counter dan tiket dapur tercetak dari sana." },
      { q: "Printer apa yang bisa dipakai?", a: "Printer thermal ESC/POS lewat LAN, Bluetooth, atau USB, serta Epson, Star, Sunmi, dan iMin." },
      { q: "Apakah menu bisa berbeda di setiap cabang?", a: "Bisa. Menu, harga, jam buka, dan cara bayar diatur per toko." },
      { q: "Bagaimana dengan data tamu?", a: "Tamu dikenali dari nomor ponsel. Promo hanya dikirim ke tamu yang sudah setuju." },
      { q: "Berapa biayanya?", a: "Silver gratis. Emas Rp199.000 per toko per bulan, ditambah 2% dari nilai pesanan yang dibayar online." },
    ],
    ctaTitle: "Lihat Servana di restoran Anda",
    ctaBody: "Kami tunjukkan alurnya dari QR di meja sampai tiket di dapur.",
  },
  product: {
    metaTitle: (name: string) => `${name} · Servana`,
    back: "Semua produk",
    soonNote: "Servana Kiosk sedang dibangun. Fitur di bawah ini adalah rencananya.",
    pairsTitle: "Lebih kuat bersama",
    ctaTitle: (name: string) => `Coba ${name} untuk restoran Anda`,
  },
  integrations: {
    metaTitle: "Integrasi · Servana",
    metaDescription: "Payment gateway, printer, dan kanal pesan yang terhubung dengan Servana.",
    eyebrow: "Integrasi",
    title: "Terhubung dengan pembayaran, printer, dan pesan Anda",
    body: "Restoran memakai akun payment gateway, printer, dan kanal pesan miliknya sendiri. Yang berlabel Segera belum bisa dipakai.",
    categories: {
      payment: "Payment gateway",
      printer: "Printer",
      messaging: "Pesan ke tamu",
    } satisfies Record<IntegrationCategory, string>,
    askTitle: "Memakai sistem lain?",
    askBody: "Beri tahu kami payment gateway atau printer yang Anda pakai saat menjadwalkan demo.",
  },
  demo: {
    metaTitle: "Jadwalkan demo · Servana",
    metaDescription: "Ceritakan restoran Anda dan kami tunjukkan Servana dari QR di meja sampai tiket di dapur.",
    eyebrow: "Jadwalkan demo",
    title: "Ceritakan restoran Anda",
    body: "Isi nama dan nama restoran, lalu tekan kirim. WhatsApp terbuka dengan pesan yang sudah tertulis, dan kami balas untuk mengatur waktu demo.",
    expect: [
      "Alur tamu memesan dari QR sampai tiket dapur tercetak",
      "Cara mengatur menu dan toko di Servana Studio",
      "Produk yang cocok untuk jumlah toko Anda",
    ],
    expectTitle: "Yang akan Anda lihat",
    form: {
      name: "Nama Anda",
      restaurant: "Nama restoran",
      city: "Kota",
      outlets: "Jumlah toko",
      outletOptions: ["1", "2 sampai 5", "6 sampai 20", "Lebih dari 20"],
      interest: "Produk yang ingin dilihat",
      pos: "POS yang dipakai sekarang (jika ada)",
      posPlaceholder: "Contoh: tidak ada",
      message: "Catatan",
      messagePlaceholder: "Contoh: kami ingin tamu bisa pesan dari meja saat jam makan siang.",
      optional: "opsional",
      sendWhatsApp: "Kirim lewat WhatsApp",
      sendEmail: "Kirim lewat email",
      required: "Isi nama dan nama restoran dulu.",
      subject: (restaurant: string) => `Demo Servana untuk ${restaurant}`,
      intro: "Halo Servana, saya ingin menjadwalkan demo.",
      notConfigured: "Kontak penjualan belum diatur di situs ini. Hubungi tim Servana secara langsung.",
    },
  },
  footer: {
    tagline: "Sistem pemesanan untuk restoran: menu QR, kasir, dan CRM.",
    products: "Produk",
    company: "Servana",
    staffLogin: "Masuk ke Servana Studio",
    nib: "NIB",
  },
};

export type SiteCopy = typeof siteId;

const siteEn: SiteCopy = {
  htmlLang: "en",
  switchTo: "Bahasa Indonesia",
  switchToLabel: "Baca dalam Bahasa Indonesia",
  skipToContent: "Skip to content",
  nav: {
    label: "Main navigation",
    products: "Products",
    integrations: "Integrations",
    faq: "FAQ",
    demo: "Book a demo",
    openMenu: "Open menu",
    closeMenu: "Close menu",
    home: "Servana, go to home page",
  },
  status: { available: "Available", soon: "Coming soon" },
  whatsapp: {
    cta: "Chat on WhatsApp",
    ctaStart: "Start now",
    ctaContact: "Open WhatsApp",
    float: "Chat with Servana on WhatsApp",
    reassurance: "Talk first. No form to fill in.",
    orForm: "Fill in the demo form",
    opensNewTab: "(opens WhatsApp)",
    message: {
      home: "Hello Servana, I'd like to know how Servana can grow my restaurant's sales.",
      integrations: "Hello Servana, I have a question about connecting Servana to my restaurant's systems.",
      demo: "Hello Servana, I'd like to book a demo.",
      pricing: (plan: string) => `Hello Servana, I am interested in the ${plan} plan for my restaurant.`,
      product: (name: string) => `Hello Servana, I'm interested in ${name} for my restaurant.`,
    },
  },
  home: {
    metaTitle: "Servana: the ordering system that grows restaurant sales",
    metaDescription: "QR menus, a cashier app and CRM in one system. Guests order for themselves, the kitchen gets the ticket, guests are invited back.",
    eyebrow: "Ordering for restaurants",
    title: "More orders from every table.",
    body: "Guests order from their phones. The kitchen gets the ticket without retyping it. Guests who visited are invited back with points and vouchers.",
    primaryCta: "See how it works",
    proof: ["No app to download", "Indonesian and English", "Works with common thermal printers"],
    heroCards: {
      order: "New order · Table 12",
      orderItems: "2 dishes",
      printed: "Kitchen ticket printed",
      points: "+45 points",
      member: "Gold member",
    },
    salesEyebrow: "Where sales leak",
    salesTitle: "Four sales leaks Servana closes",
    sales: [
      { title: "Guests don't wait to order", body: "Guests scan the QR code and order for themselves, even when it's busy." },
      { title: "Every order can grow", body: "Recommendations and cart suggestions offer dishes a guest might miss." },
      { title: "Guests come back", body: "Points and vouchers bring back guests who haven't visited in a while." },
      { title: "The menu always matches the kitchen", body: "When a dish runs out or a price changes in Studio, it applies at once on QR and at the till." },
    ],
    strengthsEyebrow: "Available now",
    strengthsTitle: "What you can use today",
    strengths: [
      { title: "Guests order for themselves", body: "Scan the QR code, pick dishes, send. No app and no account." },
      { title: "Guests return for more", body: "Points, tiers, stamps and vouchers, plus Google review invites for happy guests." },
      { title: "News for guests who agreed", body: "Receipts and promos by WhatsApp or email, only to guests who agreed." },
      { title: "Business numbers in view", body: "Food cost, profit and loss per branch, and a daily summary on the owner's WhatsApp." },
      { title: "A calmer cashier", body: "Counter on Android prints kitchen tickets and records cash, EDC and QRIS." },
      { title: "Quick to start", body: "Import a menu from a photo or PDF, try it with a test order, copy it to many branches." },
    ],
    roadmapEyebrow: "Next up",
    roadmapTitle: "What we are building",
    roadmapBody: "Not usable yet. The order may change.",
    roadmapSoon: [
      { title: "Order by WhatsApp chat", body: "Guests type their order, then reply BENAR to confirm." },
      { title: "Free-text orders read by AI", body: "A guest's sentence is matched to the menu. Anything unclear is asked about, not guessed." },
      { title: "QRIS reconciliation", body: "Online payments are matched with the money received." },
      { title: "Bulk edit and themes", body: "Change many prices at once and start from a theme for your type of business." },
      { title: "PB1 tax report", body: "A tax summary ready for your accountant." },
      { title: "Servana Kiosk", body: "A self-order screen in the shop, using the same menu." },
    ],
    compareEyebrow: "Compared with the rest",
    compareTitle: "Servana next to the tools restaurants usually use",
    compareBody: "We compare kinds of tools, not brands. \"Depends on the product\" means some have it and some don't. Ask the provider before you choose.",
    compareFeature: "Feature",
    compareColumns: ["Servana", "General POS app", "QR ordering app only"],
    compareLegend: { yes: "Yes", depends: "Depends on the product", no: "Usually not", soon: "Planned" },
    compareRows: [
      { label: "QR menu with no app download", cells: row("yes", "depends", "yes") },
      { label: "Android cashier and kitchen tickets", cells: row("yes", "yes", "no") },
      { label: "Points, stamps and vouchers", cells: row("yes", "depends", "depends") },
      { label: "Promos and receipts by WhatsApp or email", cells: row("yes", "depends", "depends") },
      { label: "Food cost, profit and loss, and till warnings", cells: row("yes", "depends", "no") },
      { label: "Online payment (Gold plan)", cells: row("soon", "depends", "depends") },
      { label: "Ordering by WhatsApp chat", cells: row("soon", "depends", "depends") },
    ],
    compareNote: "The Servana column: features running as of 6 November 2026. The other columns: a general picture from providers' public pages.",
    pricingEyebrow: "Pricing",
    pricingTitle: "Two plans, clear prices",
    pricingBody: "Start free with Silver. Move to Gold when you want guests to pay online.",
    pricingPlans: [
      {
        name: "Silver",
        price: "Free",
        unit: "no monthly fee",
        blurb: "Guests order from the QR, then pay at the till.",
        features: ["E-menu, table ordering and takeaway", "Pay at the till or on an open bill", "The Android Counter with kitchen tickets", "Menu and stores set up in Studio"],
        cta: "Start with Silver",
      },
      {
        name: "Gold",
        price: "Rp199,000",
        unit: "per store per month",
        blurb: "Everything in Silver, plus online payment and tools to bring guests back.",
        features: ["Guests pay online by QRIS and the channels the restaurant turns on", "Points, vouchers and promos by WhatsApp or email", "Food cost and profit and loss per branch"],
        cta: "Ask about Gold",
      },
    ],
    pricingFee: "Gold carries a 2% service fee on the value of orders paid online, billed monthly with the subscription. Cash and pay-at-the-till orders carry no fee. Channel fees from the payment gateway are charged separately.",
    payFlow: {
      eyebrow: "From order to meal",
      title: "Order, scan the QR, pay, food arrives",
      body: "This is how online payment works on the Gold plan, from the guest ordering to the food being ready.",
      label: "Six stages from ordering to food ready",
      steps: [
        { title: "The guest orders", body: "Picks dishes on the phone and sends the order." },
        { title: "Scan the QR", body: "The guest scans the QRIS code to pay." },
        { title: "Payment succeeds", body: "The payment through a banking or e-wallet app goes through." },
        { title: "Payment confirmed", body: "Servana checks the payment directly with the payment provider." },
        { title: "Order created", body: "The order reaches Counter and the kitchen ticket prints." },
        { title: "Ready to eat", body: "The kitchen prepares it and the guest enjoys the food." },
      ],
    },
    journeyEyebrow: "One visit",
    journeyTitle: "From the table to the next visit",
    journeyLabel: "Stages of a guest's visit",
    journey: [
      { step: "Scan", title: "Guests scan the QR code on the table", body: "The menu opens in the phone browser with the table number." },
      { step: "Choose", title: "Clear photos and options", body: "Photos, prices and extras are visible before ordering." },
      { step: "Add", title: "The cart suggests extras", body: "A matching dish can be added with one tap." },
      { step: "Pay", title: "Pay at the till, or online on Gold", body: "Guests pay at the till or by QRIS, then see the payment status." },
      { step: "Kitchen", title: "The order reaches the till and the kitchen", body: "Counter prints the kitchen ticket and the guest sees the order status." },
      { step: "Return", title: "Points today, a voucher next week", body: "The visit's points are recorded in CRM right away." },
    ],
    productsEyebrow: "Five products",
    productsTitle: "One system for the whole restaurant",
    productsBody: "All products read the same menu from Studio. Start with one, add others any time.",
    localEyebrow: "Built for restaurants in Indonesia",
    localTitle: "Your restaurant stays in front",
    local: [
      { title: "Your brand, not ours", body: "Your colours, logo and font show on the guest menu and receipts." },
      { title: "Guest payments are not cut by Servana", body: "The Gold service fee is billed separately each month, not deducted from guest payments." },
      { title: "Rupiah and two languages", body: "Prices in rupiah, tax and service charge in the order your shop sets. Guests pick Indonesian or English." },
      { title: "Till and kitchen through Counter", body: "Orders arrive in Counter and kitchen tickets print from there. No separate POS." },
    ],
    integrationsEyebrow: "Connected",
    integrationsTitle: "Works with the tools you already use",
    integrationsCta: "See all integrations",
    startEyebrow: "Getting started",
    startTitle: "Three steps to the first QR code on a table",
    start: [
      { title: "Say hello", body: "Tell us how many shops you have and how guests order now." },
      { title: "See the demo", body: "We walk through the flow, then pick the products that fit." },
      { title: "Menu goes live", body: "Upload a menu photo or PDF, check the draft, print a QR code for each table." },
    ],
    contactEyebrow: "Talk to us",
    contactTitle: "Tell us about your restaurant.",
    contactBody: "Chat on WhatsApp, or fill in the short form. Your message is already written when WhatsApp opens.",
    contactPoints: ["No account needed", "Ask for pricing for your number of stores"],
    contactFormTitle: "Short form",
    faqEyebrow: "Before you start",
    faqTitle: "Common questions",
    faq: [
      { q: "Do guests need to download an app?", a: "No. Servana Order runs in the phone browser." },
      { q: "How do guests pay?", a: "Silver: pay at the till or on an open bill. Gold adds online payment by QRIS and the channels the restaurant turns on." },
      { q: "Do I need another POS to receive orders?", a: "No. Orders arrive in Servana Counter and kitchen tickets print from there." },
      { q: "Which printers work?", a: "ESC/POS thermal printers over LAN, Bluetooth or USB, plus Epson, Star, Sunmi and iMin." },
      { q: "Can the menu differ by branch?", a: "Yes. Menu, prices, opening hours and payment methods are set per shop." },
      { q: "What about guest data?", a: "Guests are recognised by phone number. Promos go only to guests who agreed." },
      { q: "How much does it cost?", a: "Silver is free. Gold is Rp199,000 per store per month, plus 2% of the value of orders paid online." },
    ],
    ctaTitle: "See Servana in your restaurant",
    ctaBody: "We'll walk you through it, from the QR code on the table to the ticket in the kitchen.",
  },
  product: {
    metaTitle: (name: string) => `${name} · Servana`,
    back: "All products",
    soonNote: "Servana Kiosk is being built. The features below are the plan.",
    pairsTitle: "Better together",
    ctaTitle: (name: string) => `Try ${name} in your restaurant`,
  },
  integrations: {
    metaTitle: "Integrations · Servana",
    metaDescription: "The payment gateways, printers and messaging channels Servana connects to.",
    eyebrow: "Integrations",
    title: "Connected to your payments, printers and messaging",
    body: "Restaurants use their own payment gateway account, printers and messaging channels. Anything marked Coming soon cannot be used yet.",
    categories: {
      payment: "Payment gateways",
      printer: "Printers",
      messaging: "Guest messaging",
    },
    askTitle: "Using something else?",
    askBody: "Tell us which payment gateway or printer you use when you book a demo.",
  },
  demo: {
    metaTitle: "Book a demo · Servana",
    metaDescription: "Tell us about your restaurant and we'll show you Servana, from the QR code on the table to the ticket in the kitchen.",
    eyebrow: "Book a demo",
    title: "Tell us about your restaurant",
    body: "Fill in your name and restaurant, then press send. WhatsApp opens with your message written out, and we'll reply to set a time.",
    expect: [
      "A guest ordering from the QR code through to the printed kitchen ticket",
      "Setting up the menu and stores in Servana Studio",
      "Which products suit the number of stores you run",
    ],
    expectTitle: "What you'll see",
    form: {
      name: "Your name",
      restaurant: "Restaurant name",
      city: "City",
      outlets: "Number of stores",
      outletOptions: ["1", "2 to 5", "6 to 20", "More than 20"],
      interest: "Products you'd like to see",
      pos: "POS you use now (if any)",
      posPlaceholder: "For example: none",
      message: "Notes",
      messagePlaceholder: "For example: we want guests to order from the table at lunch.",
      optional: "optional",
      sendWhatsApp: "Send by WhatsApp",
      sendEmail: "Send by email",
      required: "Fill in your name and restaurant name first.",
      subject: (restaurant: string) => `Servana demo for ${restaurant}`,
      intro: "Hello Servana, I'd like to book a demo.",
      notConfigured: "Sales contact isn't set up on this site yet. Please reach the Servana team directly.",
    },
  },
  footer: {
    tagline: "Ordering for restaurants: QR menus, the counter and CRM.",
    products: "Products",
    company: "Servana",
    staffLogin: "Sign in to Servana Studio",
    nib: "Business ID (NIB)",
  },
};

/** Legal entity shown in the footer. Source: the company's NIB, issued 6 November 2026. */
export const company = {
  name: "PT Sakina Sejahtera Sentosa",
  nib: "0611260112239",
  address: "Jl. Kebon Nanas Utara No. 19, Cipinang Cempedak, Jatinegara, Jakarta Timur 13340",
  email: "hello@jamalullail.id",
};

export const siteCopy: Record<SiteLocale, SiteCopy> = { id: siteId, en: siteEn };
