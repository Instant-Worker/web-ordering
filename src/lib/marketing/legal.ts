import type { LegalDoc, SiteLocale } from "./routes";

/**
 * Text of Servana's legal pages. It describes what the code does on the date below and nothing more.
 * When data handling changes (a new processor, a new retention period, self-service deletion), change
 * this file in the same PR. DRAFT: the owner and legal counsel review it before the store listing goes live.
 */

interface LegalSection {
  heading: string;
  paragraphs?: string[];
  items?: string[];
}

export interface LegalCopy {
  metaTitle: string;
  metaDescription: string;
  title: string;
  updatedLabel: string;
  updated: string;
  /** Machine-readable date of `updated`, for the page's <time> element. */
  updatedIso: string;
  intro: string;
  sections: LegalSection[];
  contactTitle: string;
  contactBody: string;
  contactCta: string;
  contactMessage: string;
}

const privacyId: LegalCopy = {
  metaTitle: "Kebijakan privasi · Servana",
  metaDescription: "Data apa yang Servana kumpulkan dari tamu dan staf restoran, untuk apa, siapa yang memprosesnya, dan bagaimana Anda meminta penghapusan.",
  title: "Kebijakan privasi",
  updatedLabel: "Diperbarui",
  updated: "7 November 2026",
  updatedIso: "2026-11-07",
  intro:
    "Servana terdiri dari Servana Order (menu dan pesanan untuk tamu), Servana Studio (pengaturan untuk pemilik dan admin), dan Servana Counter (aplikasi kasir Android). Halaman ini menjelaskan data yang kami proses di ketiganya.",
  sections: [
    {
      heading: "Siapa kami",
      paragraphs: [
        "Servana dikelola oleh PT Sakina Sejahtera Sentosa, Jl. Kebon Nanas Utara No. 19, Cipinang Cempedak, Jatinegara, Jakarta Timur, DKI Jakarta 13340. Email: jamal@servana.id.",
      ],
    },
    {
      heading: "Siapa yang menentukan penggunaan data tamu",
      paragraphs: [
        "Data tamu (nomor ponsel, pesanan, izin promo) dikumpulkan atas nama restoran tempat Anda memesan. Restoran yang menentukan untuk apa data itu dipakai, misalnya poin dan voucher. Servana menyimpan dan memprosesnya sesuai pengaturan restoran itu.",
        "Data akun staf dan pemilik (email, kata sandi, peran) dikelola oleh Servana sebagai penyedia layanan.",
      ],
    },
    {
      heading: "Data yang kami proses",
      items: [
        "Tamu: nomor ponsel bila Anda memberikannya untuk poin atau member, nama dan email bila Anda mengisinya, isi pesanan, nomor meja, waktu pesanan, pilihan izin menerima promo, dan penilaian yang Anda kirim.",
        "Pesan WhatsApp ke nomor Servana atau nomor restoran: isi pesan dan nomor pengirim. Teks pesanan yang Anda tulis disimpan 90 hari, lalu isinya dikosongkan.",
        "Staf dan pemilik: nama, email, kata sandi (disimpan dalam bentuk hash), peran, nomor ponsel bila diisi, dan catatan kerja seperti shift, pembatalan item, dan persetujuan manajer.",
        "Teknis: catatan kesalahan dan peristiwa pemakaian berupa kode, jumlah, dan nilai rupiah. Kami tidak mengirim nama, nomor ponsel, atau email ke layanan ini.",
      ],
    },
    {
      heading: "Untuk apa data dipakai",
      items: [
        "Menerima dan menyiapkan pesanan, menampilkan statusnya, dan mencetak tiket dapur.",
        "Mencatat poin, stempel, voucher, dan tier agar tamu bisa kembali.",
        "Mengirim struk digital, serta promo hanya ke tamu yang sudah setuju. Setiap pesan promo memuat cara berhenti, dan tamu bisa membalas BERHENTI kapan saja.",
        "Memberi pemilik gambaran usaha: resep, food cost, laba rugi, dan peringatan kejanggalan di kasir.",
        "Menjaga keamanan dan memperbaiki kesalahan.",
      ],
    },
    {
      heading: "Dengan siapa data dibagikan",
      paragraphs: ["Kami tidak menjual data. Data dikirim ke penyedia berikut hanya sebatas yang perlu agar layanan berjalan."],
      items: [
        "Penyedia server tempat Servana berjalan.",
        "WhatsApp, lewat gateway OpenWA, untuk mengirim kode verifikasi, struk, dan pesan yang Anda setujui.",
        "Resend, untuk email struk dan promo.",
        "Sentry (Eropa) untuk catatan kesalahan dan PostHog (Amerika Serikat) untuk analitik pemakaian.",
        "Penyedia AI, untuk membaca foto atau PDF menu yang diunggah staf dan membantu menulis draf. Data tamu tidak dikirim ke sana.",
        "Payment gateway akan ditambahkan nanti. Sampai itu terbit, Servana tidak memproses pembayaran online.",
      ],
    },
    {
      heading: "Izin aplikasi Servana Counter",
      items: [
        "Internet dan status jaringan, untuk menerima pesanan.",
        "Bluetooth, untuk mencetak ke printer. Pada Android 11 ke bawah, sistem meminta izin lokasi agar Bluetooth dapat mencari printer. Servana tidak membaca lokasi Anda.",
        "Notifikasi dan layanan latar depan, agar pesanan baru berbunyi saat aplikasi tidak di layar.",
        "Pengecualian penghematan baterai, agar koneksi pesanan tidak diputus sistem.",
      ],
    },
    {
      heading: "Berapa lama data disimpan",
      paragraphs: [
        "Data akun disimpan selama akun aktif. Data tamu disimpan selama restoran memakai Servana atau sampai Anda meminta penghapusan. Catatan transaksi disimpan untuk pembukuan restoran dan kewajiban hukum. Teks pesanan WhatsApp dikosongkan setelah 90 hari.",
      ],
    },
    {
      heading: "Hak Anda",
      paragraphs: ["Anda dapat meminta akses, perbaikan, atau penghapusan data Anda, dan menarik izin promo kapan saja. Cara meminta penghapusan ada di halaman Hapus akun dan data."],
    },
    {
      heading: "Anak-anak",
      paragraphs: ["Servana ditujukan untuk restoran dan tamunya. Kami tidak sengaja mengumpulkan data anak di bawah 13 tahun."],
    },
    {
      heading: "Perubahan",
      paragraphs: ["Bila cara kami memproses data berubah, halaman ini diperbarui dan tanggal di atas ikut berubah."],
    },
  ],
  contactTitle: "Pertanyaan soal data Anda",
  contactBody: "Hubungi kami lewat WhatsApp. Sebutkan restoran dan nomor yang Anda pakai agar kami bisa mencarinya.",
  contactCta: "Hubungi lewat WhatsApp",
  contactMessage: "Halo Servana, saya ingin bertanya soal data pribadi saya.",
};

const privacyEn: LegalCopy = {
  metaTitle: "Privacy policy · Servana",
  metaDescription: "What data Servana collects from restaurant guests and staff, what for, who processes it, and how to ask for deletion.",
  title: "Privacy policy",
  updatedLabel: "Updated",
  updated: "7 November 2026",
  updatedIso: "2026-11-07",
  intro:
    "Servana has three parts: Servana Order (menus and orders for guests), Servana Studio (settings for owners and admins) and Servana Counter (the Android cashier app). This page explains the data we process in all three.",
  sections: [
    {
      heading: "Who we are",
      paragraphs: [
        "Servana is operated by PT Sakina Sejahtera Sentosa, Jl. Kebon Nanas Utara No. 19, Cipinang Cempedak, Jatinegara, East Jakarta, DKI Jakarta 13340, Indonesia. Email: jamal@servana.id.",
      ],
    },
    {
      heading: "Who decides how guest data is used",
      paragraphs: [
        "Guest data (phone number, orders, promo permission) is collected on behalf of the restaurant where you order. The restaurant decides what it is used for, such as points and vouchers. Servana stores and processes it according to that restaurant's settings.",
        "Staff and owner account data (email, password, role) is managed by Servana as the service provider.",
      ],
    },
    {
      heading: "Data we process",
      items: [
        "Guests: phone number if you give it for points or membership, name and email if you fill them in, order contents, table number, order time, your promo permission choices, and any rating you send.",
        "WhatsApp messages to Servana's number or a restaurant's number: the message text and the sender's number. Order text you write is kept for 90 days, then emptied.",
        "Staff and owners: name, email, password (stored as a hash), role, phone number if entered, and work records such as shifts, item voids and manager approvals.",
        "Technical: error logs and usage events made of codes, counts and rupiah amounts. We do not send names, phone numbers or emails to these services.",
      ],
    },
    {
      heading: "What the data is used for",
      items: [
        "Receiving and preparing orders, showing their status and printing kitchen tickets.",
        "Recording points, stamps, vouchers and tiers so guests have a reason to return.",
        "Sending digital receipts, and promos only to guests who agreed. Every promo message says how to stop, and a guest can reply BERHENTI at any time.",
        "Giving owners a view of the business: recipes, food cost, profit and loss, and warnings when the till looks off.",
        "Keeping the service secure and fixing errors.",
      ],
    },
    {
      heading: "Who the data is shared with",
      paragraphs: ["We do not sell data. It goes to the providers below only as far as needed for the service to work."],
      items: [
        "The server provider Servana runs on.",
        "WhatsApp, through the OpenWA gateway, to send verification codes, receipts and messages you agreed to.",
        "Resend, for receipt and promo email.",
        "Sentry (Europe) for error logs and PostHog (United States) for usage analytics.",
        "An AI provider, to read menu photos or PDFs that staff upload and help write drafts. Guest data is not sent there.",
        "A payment gateway will be added later. Until then Servana does not process online payments.",
      ],
    },
    {
      heading: "Servana Counter app permissions",
      items: [
        "Internet and network state, to receive orders.",
        "Bluetooth, to print. On Android 11 and lower the system asks for location permission so Bluetooth can find printers. Servana does not read your location.",
        "Notifications and a foreground service, so new orders sound when the app is not on screen.",
        "Battery optimisation exemption, so the order connection is not cut by the system.",
      ],
    },
    {
      heading: "How long data is kept",
      paragraphs: [
        "Account data is kept while the account is active. Guest data is kept while the restaurant uses Servana or until you ask for deletion. Transaction records are kept for the restaurant's bookkeeping and legal duties. WhatsApp order text is emptied after 90 days.",
      ],
    },
    {
      heading: "Your rights",
      paragraphs: ["You can ask for access, correction or deletion of your data, and withdraw promo permission at any time. How to ask for deletion is on the Delete account and data page."],
    },
    {
      heading: "Children",
      paragraphs: ["Servana is built for restaurants and their guests. We do not knowingly collect data from children under 13."],
    },
    {
      heading: "Changes",
      paragraphs: ["If how we process data changes, this page is updated and the date above changes with it."],
    },
  ],
  contactTitle: "Questions about your data",
  contactBody: "Contact us on WhatsApp. Tell us the restaurant and the number you used so we can find your records.",
  contactCta: "Contact us on WhatsApp",
  contactMessage: "Hello Servana, I have a question about my personal data.",
};

const termsId: LegalCopy = {
  metaTitle: "Syarat dan ketentuan · Servana",
  metaDescription: "Aturan memakai Servana Order, Servana Studio, dan Servana Counter bagi tamu, staf, dan restoran.",
  title: "Syarat dan ketentuan",
  updatedLabel: "Diperbarui",
  updated: "7 November 2026",
  updatedIso: "2026-11-07",
  intro: "Dengan memakai Servana Order, Servana Studio, atau Servana Counter, Anda menyetujui aturan di bawah ini.",
  sections: [
    {
      heading: "Siapa kami",
      paragraphs: [
        "Servana dikelola oleh PT Sakina Sejahtera Sentosa, Jl. Kebon Nanas Utara No. 19, Cipinang Cempedak, Jatinegara, Jakarta Timur, DKI Jakarta 13340. Email: jamal@servana.id.",
      ],
    },
    {
      heading: "Layanan",
      paragraphs: ["Servana menyediakan menu dan pemesanan lewat QR, aplikasi kasir, pengaturan toko, dan CRM untuk restoran. Fitur berlabel Segera belum tersedia dan dapat berubah."],
    },
    {
      heading: "Untuk tamu",
      items: [
        "Menu, harga, dan ketersediaan diatur oleh restoran. Harga dicek ulang saat pesanan dibuat, dan pesanan dapat ditolak bila menu sudah habis atau harga berubah.",
        "Pesanan dipenuhi dan dibayar di restoran tempat Anda memesan. Pertanyaan soal makanan, alergi, dan pengembalian dana ditujukan ke restoran itu.",
        "Tamu mengisi nomor ponsel dengan benar dan memakai nomor milik sendiri.",
      ],
    },
    {
      heading: "Untuk staf dan pemilik",
      items: [
        "Akun bersifat pribadi. Jaga kata sandi dan PIN, dan jangan bagikan ke orang lain.",
        "Pemilik bertanggung jawab atas isi menu, harga, pajak, dan pesan promo yang dikirim restorannya, termasuk memiliki izin tamu.",
        "Dilarang memakai Servana untuk mengirim pesan yang menipu, spam, atau melanggar hukum.",
        "Kami dapat menangguhkan akun yang melanggar aturan ini atau membahayakan layanan.",
      ],
    },
    {
      heading: "Ketersediaan",
      paragraphs: ["Kami berusaha menjaga layanan berjalan, tetapi tidak menjamin tanpa gangguan. Pesan WhatsApp bergantung pada jaringan dan kebijakan WhatsApp."],
    },
    {
      heading: "Batas tanggung jawab",
      paragraphs: ["Sejauh diizinkan hukum, Servana tidak bertanggung jawab atas kerugian tidak langsung, termasuk hilangnya penjualan akibat gangguan layanan atau jaringan."],
    },
    {
      heading: "Data",
      paragraphs: ["Cara kami memproses data dijelaskan di Kebijakan privasi. Hukum yang berlaku adalah hukum Republik Indonesia."],
    },
    {
      heading: "Perubahan",
      paragraphs: ["Kami dapat memperbarui syarat ini. Tanggal di atas menunjukkan versi terbaru."],
    },
  ],
  contactTitle: "Ada pertanyaan?",
  contactBody: "Hubungi kami lewat WhatsApp.",
  contactCta: "Hubungi lewat WhatsApp",
  contactMessage: "Halo Servana, saya ingin bertanya soal syarat dan ketentuan.",
};

const termsEn: LegalCopy = {
  metaTitle: "Terms of service · Servana",
  metaDescription: "The rules for using Servana Order, Servana Studio and Servana Counter as a guest, staff member or restaurant.",
  title: "Terms of service",
  updatedLabel: "Updated",
  updated: "7 November 2026",
  updatedIso: "2026-11-07",
  intro: "By using Servana Order, Servana Studio or Servana Counter you agree to the rules below.",
  sections: [
    {
      heading: "Who we are",
      paragraphs: [
        "Servana is operated by PT Sakina Sejahtera Sentosa, Jl. Kebon Nanas Utara No. 19, Cipinang Cempedak, Jatinegara, East Jakarta, DKI Jakarta 13340, Indonesia. Email: jamal@servana.id.",
      ],
    },
    {
      heading: "The service",
      paragraphs: ["Servana provides QR menus and ordering, a cashier app, store settings and CRM for restaurants. Features marked Coming soon are not available yet and may change."],
    },
    {
      heading: "For guests",
      items: [
        "The restaurant sets its menu, prices and availability. Prices are checked again when the order is made, and an order can be refused if a dish has run out or a price has changed.",
        "Your order is fulfilled and paid at the restaurant where you ordered. Questions about food, allergies and refunds go to that restaurant.",
        "Guests give their phone number correctly and use a number that belongs to them.",
      ],
    },
    {
      heading: "For staff and owners",
      items: [
        "Accounts are personal. Keep your password and PIN safe and do not share them.",
        "Owners are responsible for the menu, prices, tax and promo messages their restaurant sends, including holding guests' permission.",
        "Servana must not be used to send deceptive, spam or unlawful messages.",
        "We may suspend an account that breaks these rules or endangers the service.",
      ],
    },
    {
      heading: "Availability",
      paragraphs: ["We work to keep the service running but do not promise it will be uninterrupted. WhatsApp messages depend on the network and WhatsApp's policies."],
    },
    {
      heading: "Limit of liability",
      paragraphs: ["As far as the law allows, Servana is not liable for indirect loss, including lost sales caused by service or network outages."],
    },
    {
      heading: "Data",
      paragraphs: ["How we process data is explained in the Privacy policy. The governing law is the law of the Republic of Indonesia."],
    },
    {
      heading: "Changes",
      paragraphs: ["We may update these terms. The date above shows the latest version."],
    },
  ],
  contactTitle: "Questions?",
  contactBody: "Contact us on WhatsApp.",
  contactCta: "Contact us on WhatsApp",
  contactMessage: "Hello Servana, I have a question about the terms of service.",
};

const deleteId: LegalCopy = {
  metaTitle: "Hapus akun dan data · Servana",
  metaDescription: "Cara meminta penghapusan akun staf atau data tamu di Servana, apa yang dihapus, dan apa yang tetap disimpan.",
  title: "Hapus akun dan data",
  updatedLabel: "Diperbarui",
  updated: "7 November 2026",
  updatedIso: "2026-11-07",
  intro: "Halaman ini untuk staf dan pemilik yang ingin akunnya dihapus, dan untuk tamu yang ingin data pribadinya dihapus. Penghapusan dilakukan oleh tim Servana setelah Anda mengirim permintaan.",
  sections: [
    {
      heading: "Akun staf atau pemilik",
      items: [
        "Kirim permintaan lewat WhatsApp di bawah, dari nomor yang terdaftar atau dengan menyebut email akun.",
        "Kami memastikan permintaan berasal dari pemilik akun, lalu menonaktifkan dan menghapus akun itu.",
        "Bila Anda pemilik restoran, sebutkan apakah seluruh data restoran juga harus dihapus.",
      ],
    },
    {
      heading: "Data tamu",
      items: [
        "Sebutkan nomor ponsel yang Anda pakai dan nama restoran tempat Anda memesan.",
        "Kami menghapus profil Anda: nama, email, poin, voucher, dan izin promo. Kami hanya menyimpan penanda berisi hash dari nomor Anda agar profil tidak hidup lagi dari pesanan lama.",
        "Untuk berhenti menerima promo saja, balas BERHENTI di pesan WhatsApp atau pakai tautan berhenti di email.",
      ],
    },
    {
      heading: "Yang dihapus",
      items: ["Profil dan kontak tamu.", "Akun staf, kata sandi, dan peran.", "Teks pesanan WhatsApp yang tersisa.", "Semuanya paling lama 30 hari setelah permintaan terverifikasi."],
    },
    {
      heading: "Yang tetap disimpan",
      items: [
        "Catatan transaksi (isi pesanan, jumlah, waktu), karena restoran memerlukannya untuk pembukuan dan kewajiban hukum.",
        "Pada pesanan dan tagihan meja, nomor HP tamu yang dihapus hanya tersisa empat digit terakhir.",
        "Catatan keamanan dan jejak audit, seperti persetujuan manajer, tanpa informasi yang tidak perlu.",
      ],
    },
    {
      heading: "Berapa lama",
      paragraphs: ["Kami membalas dalam beberapa hari kerja dan menyelesaikan penghapusan paling lama 30 hari setelah permintaan terverifikasi."],
    },
  ],
  contactTitle: "Kirim permintaan hapus",
  contactBody: "Pesan WhatsApp di bawah sudah berisi permintaan hapus. Tambahkan nama restoran dan nomor atau email akun Anda. Bisa juga lewat email ke jamal@servana.id.",
  contactCta: "Minta hapus lewat WhatsApp",
  contactMessage: "Halo Servana, saya ingin meminta penghapusan akun dan data saya. Nama restoran: … Nomor atau email akun: …",
};

const deleteEn: LegalCopy = {
  metaTitle: "Delete account and data · Servana",
  metaDescription: "How to ask for a Servana staff account or guest data to be deleted, what is deleted, and what is kept.",
  title: "Delete account and data",
  updatedLabel: "Updated",
  updated: "7 November 2026",
  updatedIso: "2026-11-07",
  intro: "This page is for staff and owners who want their account deleted, and for guests who want their personal data deleted. The Servana team carries out the deletion after you send a request.",
  sections: [
    {
      heading: "Staff or owner account",
      items: [
        "Send a request on WhatsApp below, from the registered number or naming the account email.",
        "We confirm the request comes from the account holder, then deactivate and delete the account.",
        "If you own a restaurant, say whether all of the restaurant's data should be deleted too.",
      ],
    },
    {
      heading: "Guest data",
      items: [
        "Give the phone number you used and the name of the restaurant where you ordered.",
        "We delete your profile: name, email, points, vouchers and promo permission. We keep only a marker holding a hash of your number so the profile is not revived from old orders.",
        "To stop promos only, reply BERHENTI to the WhatsApp message or use the stop link in the email.",
      ],
    },
    {
      heading: "What is deleted",
      items: ["The guest profile and contact details.", "Staff accounts, passwords and roles.", "Any remaining WhatsApp order text.", "All of it within 30 days of a verified request."],
    },
    {
      heading: "What is kept",
      items: [
        "Transaction records (order contents, amounts, time), because the restaurant needs them for bookkeeping and legal duties.",
        "Security and audit records, such as manager approvals, without unnecessary information.",
      ],
    },
    {
      heading: "How long it takes",
      paragraphs: ["We reply within a few working days and finish the deletion within 30 days of a verified request."],
    },
  ],
  contactTitle: "Send a deletion request",
  contactBody: "The WhatsApp message below already holds the request. Add the restaurant name and your account number or email. You can also email jamal@servana.id.",
  contactCta: "Request deletion on WhatsApp",
  contactMessage: "Hello Servana, I want to request deletion of my account and data. Restaurant name: … Account number or email: …",
};

const refundId: LegalCopy = {
  metaTitle: "Refund dan pembatalan · Servana",
  metaDescription: "Cara membatalkan pesanan dan meminta pengembalian dana untuk tamu restoran, dan untuk langganan Servana Emas.",
  title: "Refund dan pembatalan",
  updatedLabel: "Diperbarui",
  updated: "9 November 2026",
  updatedIso: "2026-11-09",
  intro: "Halaman ini menjelaskan cara tamu meminta pembatalan atau pengembalian dana atas pesanan, dan cara restoran menghentikan langganan Servana Emas. Teks ini draf dan menunggu tinjauan pemilik dan penasihat hukum.",
  sections: [
    {
      heading: "Pesanan di restoran",
      items: [
        "Pesanan dipenuhi oleh restoran tempat Anda memesan, jadi restoran yang memutuskan pembatalan dan pengembalian dana. Hubungi restoran itu lebih dulu, misalnya lewat kasir.",
        "Pesanan yang belum diproses dapat dibatalkan lewat restoran. Pesanan yang sudah dibuat dinilai oleh restoran.",
        "Pesanan yang dibayar di kasir dengan tunai dikembalikan oleh restoran dengan cara yang sama.",
      ],
    },
    {
      heading: "Pembayaran online",
      items: [
        "Pembayaran online (QRIS dan kanal lain) tersedia untuk restoran paket Emas. Dana yang disetujui untuk dikembalikan dikirim ke kanal pembayaran yang Anda pakai.",
        "Lama dana tiba bergantung pada kanal pembayaran dan bank atau dompet digital Anda.",
        "Saat ini pengembalian dana online diproses oleh tim Servana bersama restoran dan penyedia pembayaran, setelah restoran menyetujuinya. Fitur pengembalian dana di dalam Servana sedang disiapkan.",
        "Bila Anda membayar dua kali atau pesanan tidak tercatat padahal dana terpotong, kirim bukti pembayaran dan nomor pesanan lewat kontak di bawah.",
      ],
    },
    {
      heading: "Langganan Servana Emas",
      items: [
        "Langganan Emas ditagih bulanan per toko, ditambah biaya layanan atas pesanan yang dibayar online.",
        "Restoran dapat berhenti kapan saja dengan menghubungi kami. Langganan berakhir di akhir periode yang sudah dibayar.",
        "Biaya periode berjalan tidak dikembalikan, kecuali ada kesalahan penagihan dari pihak kami. Kesalahan itu kami koreksi pada tagihan berikutnya atau kami kembalikan.",
      ],
    },
    {
      heading: "Cara meminta",
      paragraphs: ["Sebutkan nama restoran, nomor pesanan atau waktu pesanan, dan alasannya. Kami membalas dalam beberapa hari kerja."],
    },
  ],
  contactTitle: "Minta pembatalan atau refund",
  contactBody: "Pesan WhatsApp di bawah sudah berisi permintaan. Tambahkan nama restoran, nomor pesanan, dan bukti pembayaran. Bisa juga lewat email ke jamal@servana.id.",
  contactCta: "Minta lewat WhatsApp",
  contactMessage: "Halo Servana, saya ingin meminta pembatalan atau pengembalian dana. Nama restoran: … Nomor pesanan: … Alasan: …",
};

const refundEn: LegalCopy = {
  metaTitle: "Refunds and cancellations · Servana",
  metaDescription: "How to cancel an order and ask for a refund as a restaurant guest, and how to stop a Servana Gold subscription.",
  title: "Refunds and cancellations",
  updatedLabel: "Updated",
  updated: "9 November 2026",
  updatedIso: "2026-11-09",
  intro: "This page explains how guests ask for an order to be cancelled or refunded, and how a restaurant stops its Servana Gold subscription. The text is a draft and awaits review by the owner and legal counsel.",
  sections: [
    {
      heading: "Orders at a restaurant",
      items: [
        "The restaurant where you ordered fulfils the order, so the restaurant decides on cancellations and refunds. Contact that restaurant first, for example at the till.",
        "An order that has not been started can be cancelled through the restaurant. The restaurant assesses an order that has already been made.",
        "An order paid in cash at the till is refunded by the restaurant the same way.",
      ],
    },
    {
      heading: "Online payments",
      items: [
        "Online payment (QRIS and other channels) is available to restaurants on the Gold plan. Money approved for refund goes back to the payment channel you used.",
        "How long it takes to arrive depends on the payment channel and your bank or e-wallet.",
        "For now, online refunds are handled by the Servana team together with the restaurant and the payment provider, once the restaurant approves them. A refund feature inside Servana is being prepared.",
        "If you paid twice, or money left your account but no order was recorded, send the proof of payment and the order number through the contact below.",
      ],
    },
    {
      heading: "The Servana Gold subscription",
      items: [
        "Gold is billed monthly per store, plus a service fee on orders paid online.",
        "A restaurant can stop at any time by contacting us. The subscription ends at the end of the period already paid.",
        "The fee for the current period is not refunded, except for a billing mistake on our side. We correct such a mistake on the next invoice or refund it.",
      ],
    },
    {
      heading: "How to ask",
      paragraphs: ["Give the restaurant name, the order number or time of the order, and the reason. We reply within a few working days."],
    },
  ],
  contactTitle: "Ask for a cancellation or refund",
  contactBody: "The WhatsApp message below already holds the request. Add the restaurant name, order number and proof of payment. You can also email jamal@servana.id.",
  contactCta: "Ask on WhatsApp",
  contactMessage: "Hello Servana, I want to ask for a cancellation or refund. Restaurant name: … Order number: … Reason: …",
};

const complaintId: LegalCopy = {
  metaTitle: "Cara komplain · Servana",
  metaDescription: "Cara menyampaikan keluhan tentang pesanan, pembayaran, atau layanan Servana, dan apa yang terjadi setelahnya.",
  title: "Cara komplain",
  updatedLabel: "Diperbarui",
  updated: "9 November 2026",
  updatedIso: "2026-11-09",
  intro: "Halaman ini menjelaskan ke mana keluhan tentang pesanan, pembayaran, atau layanan Servana disampaikan dan bagaimana kami menanganinya.",
  sections: [
    {
      heading: "Keluhan tentang makanan atau pelayanan",
      paragraphs: ["Sampaikan ke restoran tempat Anda memesan. Restoran yang menyiapkan pesanan dan memutuskan penggantian atau pengembalian dana."],
    },
    {
      heading: "Keluhan tentang pembayaran atau Servana",
      items: [
        "Pembayaran terpotong tetapi pesanan tidak tercatat, pembayaran ganda, atau status pesanan yang salah.",
        "Kesalahan tagihan langganan atau biaya layanan.",
        "Masalah pada menu, aplikasi kasir, atau pesan promo dari Servana.",
      ],
    },
    {
      heading: "Cara menyampaikan",
      items: [
        "Kirim pesan WhatsApp di bawah atau email ke jamal@servana.id.",
        "Sebutkan nama restoran, nomor pesanan atau waktu kejadian, dan lampirkan bukti seperti tangkapan layar pembayaran.",
        "Kami mencatat keluhan Anda dan membalas dalam beberapa hari kerja dengan langkah berikutnya.",
      ],
    },
    {
      heading: "Bila belum selesai",
      paragraphs: ["Balas pesan yang sama dan sebut bahwa keluhan belum selesai. Kami meninjau ulang dan menjelaskan hasilnya secara tertulis."],
    },
  ],
  contactTitle: "Sampaikan keluhan",
  contactBody: "Pesan WhatsApp di bawah sudah berisi keluhan. Tambahkan nama restoran, nomor pesanan, dan buktinya. Bisa juga lewat email ke jamal@servana.id.",
  contactCta: "Sampaikan lewat WhatsApp",
  contactMessage: "Halo Servana, saya ingin menyampaikan keluhan. Nama restoran: … Nomor pesanan atau waktu: … Keluhan: …",
};

const complaintEn: LegalCopy = {
  metaTitle: "How to complain · Servana",
  metaDescription: "How to raise a complaint about an order, a payment or the Servana service, and what happens next.",
  title: "How to complain",
  updatedLabel: "Updated",
  updated: "9 November 2026",
  updatedIso: "2026-11-09",
  intro: "This page explains where to send a complaint about an order, a payment or the Servana service, and how we handle it.",
  sections: [
    {
      heading: "Complaints about food or service",
      paragraphs: ["Raise them with the restaurant where you ordered. The restaurant prepares the order and decides on a replacement or refund."],
    },
    {
      heading: "Complaints about a payment or Servana",
      items: [
        "Money taken but no order recorded, a double payment, or a wrong order status.",
        "A mistake in a subscription invoice or the service fee.",
        "A problem with the menu, the cashier app or a promo message from Servana.",
      ],
    },
    {
      heading: "How to send it",
      items: [
        "Send the WhatsApp message below or email jamal@servana.id.",
        "Give the restaurant name, the order number or time it happened, and attach proof such as a payment screenshot.",
        "We record your complaint and reply within a few working days with the next step.",
      ],
    },
    {
      heading: "If it is not resolved",
      paragraphs: ["Reply to the same message and say the complaint is still open. We review it again and explain the result in writing."],
    },
  ],
  contactTitle: "Send a complaint",
  contactBody: "The WhatsApp message below already holds the complaint. Add the restaurant name, order number and proof. You can also email jamal@servana.id.",
  contactCta: "Send on WhatsApp",
  contactMessage: "Hello Servana, I want to raise a complaint. Restaurant name: … Order number or time: … Complaint: …",
};

export const legalCopy: Record<SiteLocale, Record<LegalDoc, LegalCopy>> = {
  id: { privacy: privacyId, terms: termsId, delete: deleteId, refund: refundId, complaint: complaintId },
  en: { privacy: privacyEn, terms: termsEn, delete: deleteEn, refund: refundEn, complaint: complaintEn },
};

export const legalNavLabel: Record<SiteLocale, string> = { id: "Hukum", en: "Legal" };

export const legalFooter: Record<SiteLocale, Record<LegalDoc, string>> = {
  id: { privacy: "Kebijakan privasi", terms: "Syarat dan ketentuan", delete: "Hapus akun dan data", refund: "Refund dan pembatalan", complaint: "Cara komplain" },
  en: { privacy: "Privacy policy", terms: "Terms of service", delete: "Delete account and data", refund: "Refunds and cancellations", complaint: "How to complain" },
};
