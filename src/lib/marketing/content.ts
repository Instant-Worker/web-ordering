import type { ProductSlug, SiteLocale } from "./routes";

/**
 * Copy for Servana's public site, in Indonesian and English. Every claim here describes something
 * Servana does today or is marked `soon`. There are no customer counts, percentages or testimonials:
 * add them only with a real source (docs/CONTENT_STANDARDS.md). When an integration goes live, flip
 * its `status` in `integrations` below; the home page, product pages and integrations page all read it.
 */

export type Availability = "available" | "soon";

export interface Feature {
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

export type CompareCell = "yes" | "depends" | "no" | "soon";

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
    name: "Midtrans",
    category: "payment",
    status: "soon",
    detail: {
      id: "QRIS, e-wallet, dan virtual account lewat akun Midtrans milik restoran.",
      en: "QRIS, e-wallets and virtual accounts through the restaurant's own Midtrans account.",
    },
  },
  {
    name: "Xendit",
    category: "payment",
    status: "soon",
    detail: {
      id: "Pilihan payment gateway kedua, juga memakai akun milik restoran.",
      en: "A second payment gateway, also on the restaurant's own account.",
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
      "Tamu memindai ServQR di meja atau di kasir, lalu memesan dari ponsel mereka. Tidak perlu unduh aplikasi dan tidak perlu akun. Menu tampil dengan brand restoran Anda.",
    salesTitle: "Dari mana tambahan penjualannya",
    sales: [
      {
        title: "Pesanan masuk saat jam ramai",
        body: "Tamu tidak perlu menunggu pelayan datang membawa menu. Mereka bisa pesan begitu duduk, dan bisa pesan lagi kapan saja dari meja yang sama.",
      },
      {
        title: "Rekomendasi di bagian atas menu",
        body: "Anda memilih menu yang ingin ditonjolkan di Servana Studio. Menu itu tampil pertama, dengan foto besar dan tombol tambah satu ketuk.",
      },
      {
        title: "Saran di keranjang",
        body: "Sebelum membayar, keranjang menampilkan menu yang cocok ditambah, seperti minuman untuk makanan yang sudah dipilih.",
      },
      {
        title: "Pilihan tambahan dengan harga yang jelas",
        body: "Ukuran, topping, dan level pedas tampil dengan harganya. Tamu melihat totalnya sebelum menambah ke keranjang.",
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
    heroTitle: "Kasir menerima pesanan dari QR, kiosk, dan meja kasir di satu layar.",
    heroBody:
      "Servana Counter berjalan di tablet atau perangkat kasir Android. Pesanan baru dari tamu langsung muncul, tiket dapur tercetak, dan kasir tetap bisa mencatat pesanan sendiri.",
    salesTitle: "Dari mana tambahan penjualannya",
    sales: [
      {
        title: "Tidak ada pesanan yang terlewat",
        body: "Pesanan dari QR muncul di Counter begitu dibuat, dan tiket dapur tercetak tanpa menunggu kasir menekan tombol.",
      },
      {
        title: "Meja cepat kosong untuk tamu berikutnya",
        body: "Kasir melihat meja mana yang terbuka, menutup tagihan, dan mencetak QR meja baru dari layar yang sama.",
      },
      {
        title: "Poin untuk pesanan di kasir juga",
        body: "Kasir bisa mencatat nomor ponsel tamu saat bayar, sehingga pesanan di kasir tetap masuk ke CRM.",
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
      { title: "Dipasangkan dengan kode", body: "Admin membuat kode pasang di Servana Studio. Kode hanya berlaku sekali." },
    ],
    pairsWith: ["order", "studio", "crm"],
  },
  studio: {
    name: "Servana Studio",
    tagline: "Menu, toko, brand, dan staf dalam satu tempat",
    status: "available",
    heroTitle: "Ubah menu sekali, berlaku di QR, kiosk, dan kasir.",
    heroBody:
      "Servana Studio adalah tempat pemilik dan admin restoran mengatur menu, harga, jam buka, cara bayar, brand, staf, dan perangkat untuk setiap toko.",
    salesTitle: "Dari mana tambahan penjualannya",
    sales: [
      {
        title: "Menu baru tayang hari ini",
        body: "Unggah foto atau PDF menu lama, AI membacanya menjadi draf menu, lalu Anda memeriksa dan menerbitkannya.",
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
      { title: "Brand restoran", body: "Warna, logo, nama, font, dan media sosial tampil di menu tamu, kiosk, dan struk." },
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
      "Servana CRM mengenali tamu dari nomor ponselnya di setiap pesanan, dari QR maupun kasir. Anda mengatur poin, tier, dan voucher, lalu mengirim pesan ke kelompok tamu yang tepat.",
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
        body: "Servana mempelajari pesanan dan menu yang dilihat tamu, lalu menyarankan menu yang kemungkinan mereka pesan.",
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
      "Guests scan the ServQR code on the table or at the counter and order from their own phone. No app to download and no account. The menu carries your restaurant's brand.",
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
    heroTitle: "Orders from QR, kiosks and the counter on one screen.",
    heroBody:
      "Servana Counter runs on Android tablets and cashier devices. New guest orders appear straight away, kitchen tickets print, and cashiers can still take orders themselves.",
    salesTitle: "Where the extra sales come from",
    sales: [
      {
        title: "No missed orders",
        body: "QR orders appear in Counter as soon as they're placed, and kitchen tickets print without anyone pressing a button.",
      },
      {
        title: "Tables free up faster",
        body: "Cashiers see which tables are open, close the bill and print a new table QR code from the same screen.",
      },
      {
        title: "Points for counter orders too",
        body: "Cashiers can record the guest's phone number at payment, so counter orders still reach the CRM.",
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
      { title: "Paired with a code", body: "An admin creates a pairing code in Servana Studio. Each code works once." },
    ],
    pairsWith: ["order", "studio", "crm"],
  },
  studio: {
    name: "Servana Studio",
    tagline: "Menu, stores, brand and staff in one place",
    status: "available",
    heroTitle: "Change the menu once. It updates on QR, kiosks and the counter.",
    heroBody:
      "Servana Studio is where restaurant owners and admins set the menu, prices, opening hours, payment options, brand, staff and devices for each store.",
    salesTitle: "Where the extra sales come from",
    sales: [
      {
        title: "A new menu live today",
        body: "Upload photos or a PDF of your current menu. AI reads it into a draft, and you check it before publishing.",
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
      { title: "Your brand", body: "Colours, logo, name, font and social links show on the guest menu, kiosks and receipts." },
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
      "Servana CRM recognises guests by phone number on every order, from QR or the counter. You set points, tiers and vouchers, then message the right group of guests.",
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
        body: "Servana learns from each guest's orders and the dishes they look at, then suggests dishes they're likely to order.",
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
      pricing: "Halo Servana, tolong kabari saya begitu daftar harga Servana terbit.",
      product: (name: string) => `Halo Servana, saya tertarik dengan ${name} untuk restoran saya.`,
    },
  },
  home: {
    metaTitle: "Servana: sistem pemesanan yang menaikkan penjualan restoran",
    metaDescription:
      "Menu QR, kiosk, aplikasi kasir, dan CRM dalam satu sistem. Tamu memesan sendiri, dapur langsung menerima tiket, dan tamu diajak kembali.",
    eyebrow: "Sistem pemesanan untuk restoran",
    title: "Lebih banyak pesanan dari setiap meja.",
    body: "Servana menyatukan menu QR, kiosk, kasir, dan CRM. Tamu memesan sendiri dari ponsel, dapur menerima tiketnya tanpa ditulis ulang, dan tamu yang pernah datang diajak kembali dengan poin dan voucher.",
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
      {
        problem: "Jam makan siang, pelayan kewalahan. Tamu menunggu lama untuk memesan, lalu memesan lebih sedikit atau pergi.",
        title: "Tamu tidak menunggu untuk memesan",
        body: "Saat ramai, tamu memindai QR dan memesan sendiri, lalu menambah pesanan kapan saja tanpa memanggil pelayan.",
      },
      {
        problem: "Pelayan yang sibuk lupa menawarkan minuman, ukuran lebih besar, atau topping.",
        title: "Setiap pesanan bisa bertambah",
        body: "Rekomendasi di atas menu, pilihan tambahan dengan harga yang jelas, dan saran di keranjang menunjukkan menu yang mungkin terlewat.",
      },
      {
        problem: "Tamu datang sekali, puas, lalu tidak ada cara untuk mengajaknya kembali.",
        title: "Tamu datang lagi",
        body: "Servana CRM mengenali tamu dari nomor ponselnya, memberi poin dan tier, lalu mengirim voucher ke tamu yang lama tidak datang.",
      },
      {
        problem: "Menu habis baru ketahuan setelah tamu memesan, dan tamu kecewa sebelum makanannya datang.",
        title: "Menu selalu sesuai dapur",
        body: "Menu habis, jam buka, dan harga diubah di Servana Studio dan langsung berlaku di QR, kiosk, dan kasir. Tamu tidak memesan yang tidak tersedia.",
      },
    ],
    strengthsEyebrow: "Yang sudah jalan",
    strengthsTitle: "Enam hal yang Servana kerjakan untuk restoran Anda",
    strengthsBody: "Semua yang ada di bagian ini sudah bisa dipakai hari ini.",
    strengths: [
      {
        title: "Tamu pesan sendiri",
        body: "Pindai QR di meja, pilih menu, kirim. Tanpa unduh aplikasi dan tanpa akun.",
        points: ["Dine-in, bawa pulang, dan e-menu", "Pilihan tambahan bertingkat dengan harga jelas", "Status pesanan terlihat di ponsel tamu"],
      },
      {
        title: "Tamu kembali lagi",
        body: "Setiap tamu dikenali dari nomor ponsel, lalu diajak balik dengan hadiah yang Anda atur.",
        points: ["Poin, tier, dan kartu stempel", "Voucher untuk tamu yang lama tidak datang", "Undangan ulasan Google untuk tamu yang puas"],
      },
      {
        title: "Kabar ke tamu yang setuju",
        body: "Struk digital dan promo dikirim lewat WhatsApp atau email, hanya ke tamu yang sudah memberi izin.",
        points: ["Struk digital di WhatsApp", "Promo dengan batas kirim agar tamu tidak kebanjiran", "Tamu bisa berhenti kapan saja"],
      },
      {
        title: "Angka usaha terlihat",
        body: "Pemilik tahu untung, bukan hanya omzet, tanpa menunggu laporan akhir bulan.",
        points: ["Resep dan food cost otomatis", "Laba rugi per cabang", "Ringkasan harian ke WhatsApp pemilik"],
      },
      {
        title: "Kasir lebih tenang",
        body: "Servana Counter di Android menerima pesanan, mencetak tiket dapur, dan mencatat pembayaran.",
        points: ["Tunai, EDC, dan QRIS di satu alur", "PIN manajer untuk batal dan refund", "Peringatan bila ada kejanggalan di kasir"],
      },
      {
        title: "Cepat mulai, mudah tumbuh",
        body: "Dari satu kedai sampai banyak cabang, tanpa mengetik ulang menu.",
        points: ["Impor menu dari foto atau PDF", "Pesanan uji sebelum tayang", "Salin menu ke banyak cabang sekaligus"],
      },
    ],
    roadmapEyebrow: "Yang akan hadir",
    roadmapTitle: "Sedang kami siapkan berikutnya",
    roadmapBody: "Urutannya bisa berubah mengikuti kebutuhan restoran. Yang berlabel Segera belum bisa dipakai.",
    roadmapSoon: [
      { title: "Bayar online langsung ke akun Anda", body: "QRIS, e-wallet, dan virtual account lewat akun payment gateway milik restoran." },
      { title: "Pesan lewat chat WhatsApp", body: "Tamu menulis pesanannya di WhatsApp, lalu mengonfirmasi dengan satu kata sebelum pesanan masuk." },
      { title: "Pesanan ditulis bebas, dibaca AI", body: "Kalimat tamu dicocokkan ke menu Anda. Bagian yang belum jelas ditanyakan, tidak ditebak." },
      { title: "Rekonsiliasi pembayaran QRIS", body: "Pembayaran online dicocokkan dengan dana yang masuk, supaya selisih cepat ketahuan." },
      { title: "Edit menu massal dan tema siap pakai", body: "Ubah banyak harga sekaligus seperti di spreadsheet, dan mulai dari tema sesuai jenis usaha." },
      { title: "Laporan pajak PB1", body: "Rekap pajak restoran siap diserahkan ke akuntan." },
      { title: "Servana Kiosk", body: "Layar pesan mandiri di toko, memakai menu yang sama." },
    ],
    compareEyebrow: "Dibandingkan dengan yang lain",
    compareTitle: "Servana dibanding jenis alat yang biasa dipakai restoran",
    compareBody: "Kami membandingkan jenis alat, bukan merek. Tiap produk berbeda, jadi \"tergantung produk\" berarti ada yang punya dan ada yang tidak. Tanyakan langsung ke penyedianya sebelum memilih.",
    compareFeature: "Fitur",
    compareColumns: ["Servana", "Aplikasi kasir umum", "Aplikasi QR order saja"],
    compareLegend: { yes: "Ada", depends: "Tergantung produk", no: "Biasanya tidak ada", soon: "Segera" },
    compareRows: [
      { label: "Menu QR tanpa unduh aplikasi", cells: row("yes", "depends", "yes") },
      { label: "Kasir Android dan tiket dapur", cells: row("yes", "yes", "no") },
      { label: "Poin, stempel, dan voucher", cells: row("yes", "depends", "depends") },
      { label: "Promo dan struk lewat WhatsApp atau email", cells: row("yes", "depends", "depends") },
      { label: "Food cost, laba rugi, dan peringatan kasir", cells: row("yes", "depends", "no") },
      { label: "Bayar online ke akun restoran sendiri", cells: row("soon", "depends", "depends") },
      { label: "Tamu memesan lewat obrolan WhatsApp", cells: row("soon", "depends", "depends") },
    ],
    compareNote: "Isi kolom Servana dari fitur yang sudah berjalan per 6 November 2026. Kolom lain adalah gambaran umum dari halaman resmi penyedia dan bisa berubah.",
    pricingEyebrow: "Harga",
    pricingTitle: "Harga segera hadir",
    pricingBody: "Kami sedang menyusun paket yang jelas untuk satu kedai sampai banyak cabang. Hubungi kami dan Anda kami kabari lebih dulu begitu daftar harganya terbit.",
    pricingBadge: "Segera hadir",
    pricingCta: "Kabari saya soal harga",
    journeyEyebrow: "Satu kunjungan",
    journeyTitle: "Dari meja sampai tamu kembali lagi",
    journeyLabel: "Tahap kunjungan tamu",
    journey: [
      {
        step: "Pindai",
        title: "Tamu memindai QR di meja",
        body: "Menu terbuka dengan nama restoran, toko, dan nomor meja, langsung di browser ponsel.",
      },
      {
        step: "Pilih",
        title: "Foto dan pilihan yang mudah dipahami",
        body: "Tamu melihat foto, deskripsi, dan pilihan tambahan beserta harganya, lalu menambah catatan untuk dapur.",
      },
      {
        step: "Tambah",
        title: "Keranjang menyarankan yang cocok",
        body: "Sebelum membayar, tamu melihat menu yang cocok ditambah dan bisa menambahkannya dengan satu ketuk.",
      },
      {
        step: "Dapur",
        title: "Pesanan sampai ke kasir dan dapur",
        body: "Servana Counter menerima pesanan dan mencetak tiket dapur. Tamu melihat nomor dan status pesanannya.",
      },
      {
        step: "Kembali",
        title: "Poin hari ini, voucher minggu depan",
        body: "Tamu memasukkan nomor ponsel, dan poin kunjungan ini langsung tercatat di Servana CRM.",
      },
    ],
    productsEyebrow: "Lima produk",
    productsTitle: "Satu sistem untuk seluruh restoran",
    productsBody: "Semua produk membaca menu dan pengaturan toko yang sama dari Servana Studio. Mulai dari satu produk, tambah yang lain saat perlu.",
    localEyebrow: "Dibuat untuk restoran di Indonesia",
    localTitle: "Restoran Anda tetap jadi yang utama",
    local: [
      {
        title: "Brand Anda, bukan brand kami",
        body: "Warna, logo, font, dan media sosial restoran tampil di menu tamu, kiosk, dan struk.",
      },
      {
        title: "Dana langsung ke akun Anda",
        body: "Pembayaran online memakai akun payment gateway milik restoran sendiri. Servana tidak menahan dana Anda.",
      },
      {
        title: "Rupiah dan dua bahasa",
        body: "Harga dan total dalam rupiah, dengan pajak dan biaya layanan dihitung sesuai urutan yang toko Anda pilih. Tamu memilih Bahasa Indonesia atau English.",
      },
      {
        title: "Kasir dan dapur lewat Counter",
        body: "Pesanan tamu masuk ke Servana Counter, dan tiket dapur tercetak dari sana. Tidak perlu POS terpisah untuk menerimanya.",
      },
    ],
    integrationsEyebrow: "Terhubung",
    integrationsTitle: "Bekerja dengan alat yang sudah Anda pakai",
    integrationsCta: "Lihat semua integrasi",
    startEyebrow: "Cara mulai",
    startTitle: "Tiga langkah sampai QR pertama di meja",
    start: [
      { title: "Sapa kami", body: "Sebutkan jumlah toko, cara tamu memesan sekarang, dan POS yang dipakai." },
      { title: "Lihat demonya", body: "Kami peragakan alurnya di layar, lalu memilih bersama produk yang cocok untuk restoran Anda." },
      { title: "Menu tayang", body: "Unggah foto atau PDF menu ke Servana Studio, periksa drafnya, lalu cetak QR untuk setiap meja." },
    ],
    contactEyebrow: "Ngobrol dengan kami",
    contactTitle: "Ceritakan restoran Anda. Kami tunjukkan di mana pesanan bisa bertambah.",
    contactBody: "Chat langsung di WhatsApp, atau isi formulir singkat ini dan pesan Anda sudah tertulis saat WhatsApp terbuka.",
    contactPoints: ["Tidak perlu membuat akun", "Tanyakan harga untuk jumlah toko Anda"],
    contactFormTitle: "Formulir singkat",
    faqEyebrow: "Sebelum mulai",
    faqTitle: "Pertanyaan yang sering muncul",
    faq: [
      {
        q: "Apakah tamu perlu mengunduh aplikasi?",
        a: "Tidak. Servana Order berjalan di browser ponsel. Tamu cukup memindai QR atau membuka tautan.",
      },
      {
        q: "Bagaimana tamu membayar?",
        a: "Setiap toko memilih: bayar di kasir, open bill, atau bayar online. Bayar online lewat Midtrans (QRIS, e-wallet, virtual account) sedang disiapkan.",
      },
      {
        q: "Apakah saya perlu POS lain untuk menerima pesanan?",
        a: "Tidak. Menu diatur di Servana Studio, pesanan masuk ke Servana Counter, dan tiket dapur tercetak dari sana.",
      },
      {
        q: "Printer apa yang bisa dipakai?",
        a: "Servana Counter mendukung printer thermal ESC/POS lewat LAN, Bluetooth, atau USB, serta printer Epson, Star, Sunmi, dan iMin.",
      },
      {
        q: "Apakah menu bisa berbeda di setiap cabang?",
        a: "Bisa. Menu, harga, jam buka, dan cara bayar diatur per toko.",
      },
      {
        q: "Bagaimana dengan data tamu?",
        a: "Tamu dikenali dari nomor ponsel yang mereka berikan. Pesan promosi hanya dikirim ke tamu yang sudah setuju menerimanya.",
      },
      {
        q: "Berapa biayanya?",
        a: "Jadwalkan demo, ceritakan jumlah toko dan produk yang Anda butuhkan, lalu kami kirim penawarannya.",
      },
    ],
    ctaTitle: "Lihat Servana di restoran Anda",
    ctaBody: "Ceritakan restoran Anda. Kami tunjukkan alurnya dari QR di meja sampai tiket di dapur.",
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
    body: "Servana memakai adaptor untuk setiap sistem luar, jadi restoran memakai penyedia pembayaran, printer, dan pesan yang tersedia di halaman ini. Setiap restoran memakai akunnya sendiri.",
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
    tagline: "Sistem pemesanan untuk restoran: menu QR, kiosk, kasir, dan CRM.",
    products: "Produk",
    company: "Servana",
    staffLogin: "Masuk ke Servana Studio",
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
      pricing: "Hello Servana, please tell me when the Servana price list is out.",
      product: (name: string) => `Hello Servana, I'm interested in ${name} for my restaurant.`,
    },
  },
  home: {
    metaTitle: "Servana: the ordering system that grows restaurant sales",
    metaDescription:
      "QR menus, kiosks, a cashier app and CRM in one system. Guests order for themselves, the kitchen gets the ticket, and guests come back.",
    eyebrow: "Ordering for restaurants",
    title: "More orders from every table.",
    body: "Servana brings QR menus, kiosks, the counter and CRM together. Guests order from their phones, the kitchen gets the ticket without anyone rewriting it, and guests who visited once are invited back with points and vouchers.",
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
      {
        problem: "At lunch the floor staff are stretched. Guests wait to order, then order less or leave.",
        title: "Guests don't wait to order",
        body: "At busy times guests scan the QR code and order for themselves, then add more whenever they like without calling anyone over.",
      },
      {
        problem: "Busy staff forget to offer a drink, a larger size or a topping.",
        title: "Every order can grow",
        body: "Recommendations at the top of the menu, add-ons with clear prices and suggestions in the cart show dishes guests might have missed.",
      },
      {
        problem: "A guest comes once, enjoys it, and you have no way to invite them back.",
        title: "Guests come back",
        body: "Servana CRM recognises guests by phone number, gives points and tiers, and sends vouchers to guests who haven't been back in a while.",
      },
      {
        problem: "A dish turns out to be sold out after the guest has ordered, and they're let down before the food arrives.",
        title: "The menu matches the kitchen",
        body: "Sold-out dishes, opening hours and prices change in Servana Studio and apply at once on QR, kiosks and the counter. Guests don't order what isn't available.",
      },
    ],
    strengthsEyebrow: "Working today",
    strengthsTitle: "Six things Servana does for your restaurant",
    strengthsBody: "Everything in this section is ready to use today.",
    strengths: [
      {
        title: "Guests order for themselves",
        body: "Scan the QR code on the table, pick dishes, send. No app and no account.",
        points: ["Dine-in, takeaway and e-menu", "Tiered options with clear prices", "Order status on the guest's phone"],
      },
      {
        title: "Guests return for more",
        body: "Each guest is recognised by phone number and invited back with rewards you set.",
        points: ["Points, tiers and stamp cards", "Vouchers for guests who haven't visited in a while", "Google review invites for happy guests"],
      },
      {
        title: "News for guests who agreed",
        body: "Digital receipts and promos go out by WhatsApp or email, only to guests who gave permission.",
        points: ["Digital receipts on WhatsApp", "Promo send limits so guests aren't flooded", "Guests can stop at any time"],
      },
      {
        title: "Business numbers in view",
        body: "Owners see profit, not just revenue, without waiting for a month-end report.",
        points: ["Recipes and automatic food cost", "Profit and loss per branch", "Daily summary to the owner's WhatsApp"],
      },
      {
        title: "A calmer cashier",
        body: "Servana Counter on Android takes orders, prints kitchen tickets and records payments.",
        points: ["Cash, EDC and QRIS in one flow", "Manager PIN for voids and refunds", "A warning when the till looks off"],
      },
      {
        title: "Quick to start, easy to grow",
        body: "From one shop to many branches, without retyping the menu.",
        points: ["Import a menu from a photo or PDF", "Test orders before going live", "Copy the menu to many branches at once"],
      },
    ],
    roadmapEyebrow: "Coming next",
    roadmapTitle: "What we are building next",
    roadmapBody: "The order may change with restaurants' needs. Anything marked Coming soon cannot be used yet.",
    roadmapSoon: [
      { title: "Online payment straight to your account", body: "QRIS, e-wallets and virtual accounts through the restaurant's own payment gateway account." },
      { title: "Order by WhatsApp chat", body: "Guests type their order in WhatsApp and confirm with one word before it goes through." },
      { title: "Free-text orders read by AI", body: "A guest's sentence is matched to your menu. Anything unclear is asked about, not guessed." },
      { title: "QRIS payment reconciliation", body: "Online payments are matched with the money received, so mismatches show up fast." },
      { title: "Bulk menu editing and ready-made themes", body: "Change many prices at once like a spreadsheet, and start from a theme for your type of business." },
      { title: "PB1 tax report", body: "A restaurant tax summary ready for your accountant." },
      { title: "Servana Kiosk", body: "A self-order screen in the shop, using the same menu." },
    ],
    compareEyebrow: "Compared with the rest",
    compareTitle: "Servana next to the kinds of tools restaurants usually use",
    compareBody: "We compare kinds of tools, not brands. Products differ, so \"depends on the product\" means some have it and some don't. Ask the provider directly before you choose.",
    compareFeature: "Feature",
    compareColumns: ["Servana", "General POS app", "QR ordering app only"],
    compareLegend: { yes: "Yes", depends: "Depends on the product", no: "Usually not", soon: "Planned" },
    compareRows: [
      { label: "QR menu with no app download", cells: row("yes", "depends", "yes") },
      { label: "Android cashier and kitchen tickets", cells: row("yes", "yes", "no") },
      { label: "Points, stamps and vouchers", cells: row("yes", "depends", "depends") },
      { label: "Promos and receipts by WhatsApp or email", cells: row("yes", "depends", "depends") },
      { label: "Food cost, profit and loss, and till warnings", cells: row("yes", "depends", "no") },
      { label: "Online payment to the restaurant's own account", cells: row("soon", "depends", "depends") },
      { label: "Ordering by WhatsApp chat", cells: row("soon", "depends", "depends") },
    ],
    compareNote: "The Servana column reflects features running as of 6 November 2026. The other columns are a general picture from providers' public pages and can change.",
    pricingEyebrow: "Pricing",
    pricingTitle: "Pricing coming soon",
    pricingBody: "We are putting together clear plans for one shop up to many branches. Get in touch and we will tell you first when the price list is out.",
    pricingBadge: "Coming soon",
    pricingCta: "Tell me about pricing",
    journeyEyebrow: "One visit",
    journeyTitle: "From the table to the next visit",
    journeyLabel: "Stages of a guest's visit",
    journey: [
      {
        step: "Scan",
        title: "The guest scans the table QR code",
        body: "The menu opens with the restaurant, store and table number, right in the phone's browser.",
      },
      {
        step: "Choose",
        title: "Photos and options that are easy to follow",
        body: "Guests see photos, descriptions and add-ons with their prices, and can leave a note for the kitchen.",
      },
      {
        step: "Add",
        title: "The cart suggests what goes well",
        body: "Before paying, guests see dishes that go well with their order and add them with one tap.",
      },
      {
        step: "Kitchen",
        title: "The order reaches the counter and kitchen",
        body: "Servana Counter receives the order and prints the kitchen ticket. The guest sees the order number and status.",
      },
      {
        step: "Return",
        title: "Points today, a voucher next week",
        body: "Guests enter their phone number and the points from this visit go straight into Servana CRM.",
      },
    ],
    productsEyebrow: "Five products",
    productsTitle: "One system for the whole restaurant",
    productsBody: "Every product reads the same menu and store settings from Servana Studio. Start with one and add the others when you need them.",
    localEyebrow: "Built for restaurants in Indonesia",
    localTitle: "Your restaurant stays in front",
    local: [
      {
        title: "Your brand, not ours",
        body: "Your colours, logo, font and social links show on the guest menu, kiosks and receipts.",
      },
      {
        title: "Money goes to your account",
        body: "Online payments use the restaurant's own payment gateway account. Servana never holds your funds.",
      },
      {
        title: "Rupiah and two languages",
        body: "Prices and totals in rupiah, with tax and service charge calculated in the order your store chooses. Guests choose Indonesian or English.",
      },
      {
        title: "Cashier and kitchen through Counter",
        body: "Guest orders arrive in Servana Counter, and kitchen tickets print from there. No separate POS is needed to receive them.",
      },
    ],
    integrationsEyebrow: "Connected",
    integrationsTitle: "Works with the tools you already use",
    integrationsCta: "See all integrations",
    startEyebrow: "Getting started",
    startTitle: "Three steps to the first QR code on a table",
    start: [
      { title: "Say hello", body: "Say how many stores you have, how guests order today, and which POS you use." },
      { title: "See the demo", body: "We walk through the flow on screen, then pick the products that suit your restaurant together." },
      { title: "Go live", body: "Upload photos or a PDF of your menu to Servana Studio, check the draft, then print a QR code for every table." },
    ],
    contactEyebrow: "Talk to us",
    contactTitle: "Tell us about your restaurant. We'll show you where orders can grow.",
    contactBody: "Chat on WhatsApp straight away, or fill in this short form and your message is already written when WhatsApp opens.",
    contactPoints: ["No account needed", "Ask for pricing for your number of stores"],
    contactFormTitle: "Short form",
    faqEyebrow: "Before you start",
    faqTitle: "Common questions",
    faq: [
      {
        q: "Do guests need to download an app?",
        a: "No. Servana Order runs in the phone's browser. Guests scan a QR code or open a link.",
      },
      {
        q: "How do guests pay?",
        a: "Each store chooses: pay at the counter, open bill, or pay online. Online payment through Midtrans (QRIS, e-wallets, virtual accounts) is being prepared.",
      },
      {
        q: "Do I need another POS to receive orders?",
        a: "No. The menu is set in Servana Studio, orders arrive in Servana Counter, and kitchen tickets print from there.",
      },
      {
        q: "Which printers work?",
        a: "Servana Counter supports ESC/POS thermal printers over LAN, Bluetooth or USB, plus Epson, Star, Sunmi and iMin printers.",
      },
      {
        q: "Can each branch have a different menu?",
        a: "Yes. Menu, prices, opening hours and payment options are set per store.",
      },
      {
        q: "What about guest data?",
        a: "Guests are recognised by the phone number they give. Promotional messages go only to guests who agreed to receive them.",
      },
      {
        q: "How much does it cost?",
        a: "Book a demo, tell us how many stores and which products you need, and we'll send a quote.",
      },
    ],
    ctaTitle: "See Servana in your restaurant",
    ctaBody: "Tell us about your restaurant. We'll walk you through it, from the QR code on the table to the ticket in the kitchen.",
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
    body: "Servana uses an adapter for each outside system, so restaurants use the payment, printer and messaging providers listed on this page. Every restaurant uses its own accounts.",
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
    tagline: "Ordering for restaurants: QR menus, kiosks, the counter and CRM.",
    products: "Products",
    company: "Servana",
    staffLogin: "Sign in to Servana Studio",
  },
};

export const siteCopy: Record<SiteLocale, SiteCopy> = { id: siteId, en: siteEn };
