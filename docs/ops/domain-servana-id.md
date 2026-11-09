# Pindah domain publik ke servana.id — 2026-11-09

Alamat publik Servana pindah dari `servana.jamalullail.id` ke **`servana.id`**, lalu host lama dicabut
sepenuhnya atas permintaan owner. Dokumen ini mencatat apa yang berubah, bukti yang diambil, dan apa
yang masih terbuka.

## Ringkas

| Bagian | Status |
| --- | --- |
| Zone DNS `servana.id` di Cloudflare | Selesai, `active` 2026-11-09 08:53Z |
| Web (Coolify app `servana`) melayani `servana.id` + `www` | Selesai, cert Let's Encrypt terbit |
| `SITE_URL` / `ORDER_BASE_URL` / `STORAGE_PUBLIC_BASE_URL` | Selesai (prod + preview), canonical/sitemap/foto ikut |
| Email kontak di halaman legal → `jamal@servana.id` | Selesai |
| Mailbox `jamal@servana.id` | **Belum** — diblokir DNS zone di cluster neohosting |
| `servana.jamalullail.id` | **Dicabut**: record A dihapus, host dikeluarkan dari app, probe CI dipindah |

## 1. DNS (Cloudflare)

Zone `servana.id` (`a360e6d0d83a1d803448d4746b72876a`), nameserver `jewel.ns.cloudflare.com` +
`nico.ns.cloudflare.com`. Registrar: PT Biznet Gio Nusantara.

| Type | Name | Value |
| --- | --- | --- |
| A | servana.id | 5.223.60.108 |
| A | www.servana.id | 5.223.60.108 |
| A | mail.servana.id | 103.125.180.24 |
| MX | servana.id (0) | mail.servana.id |
| TXT | servana.id | `v=spf1 +mx ip4:103.125.180.24 include:_spf.smtp-sw.h.biznetgio.com ~all` |
| TXT | _dmarc.servana.id | `v=DMARC1; p=none` |

Semua record `proxied=false`: Traefik di origin memegang TLS, jadi Cloudflare tidak perlu mem-proxy, dan
`/media` (Garage S3) tetap dilayani langsung. `ftp.servana.id` dari zone lama tidak dibuat ulang — tidak
dipakai.

**Dicabut:** record A `servana.jamalullail.id` di zone `jamalullail.id` dihapus. Zone `jamalullail.id`
sendiri tidak disentuh — apex, MX, DKIM, SPF, dan DMARC-nya utuh, jadi email `@jamalullail.id` aman.

## 2. Aplikasi (Coolify)

App `servana` (uuid `ke4wbvhinavug5x1j9nrfzlr`) melayani tiga host:

```
https://servana.id
https://www.servana.id
https://servana.5.223.60.108.sslip.io   (cadangan)
```

Tiga env build-time dipindah ke host baru, di scope produksi **dan** preview:

| Key | Nilai |
| --- | --- |
| `SITE_URL` | `https://servana.id` |
| `ORDER_BASE_URL` | `https://servana.id` |
| `STORAGE_PUBLIC_BASE_URL` | `https://servana.id/media` |

`next.config.ts` membaca `STORAGE_PUBLIC_BASE_URL` saat build untuk allowlist `_next/image`, jadi pindah
host **wajib rebuild**, bukan restart.

**Jebakan build-arg:** `scripts/build-args.sh` mengambil nilai build-arg dari container yang **sedang
jalan**, bukan dari env API. Kalau env baru ditulis ke Coolify lalu `scripts/deploy-coolify.sh` langsung
dijalankan, image dibuild dengan nilai lama. Urutannya: tulis env → deploy sekali supaya container
memegang nilai baru → baru build/deploy. Gejalanya `/` tetap 200 tapi `<link rel="canonical">` dan
`sitemap.xml` masih host lama. Ini terjadi pada percobaan pertama dan hilang setelah deploy kedua.

**Probe deploy:** `DOMAIN` di job `Deploy production` (`ci.yml`) memakai `servana.id`. Sebelumnya
`servana.jamalullail.id`; kalau dibiarkan, setiap deploy berikutnya gagal karena host itu sekarang 503.

## 3. Canonical, sitemap, dan tautan

Tidak ada host yang di-hardcode: `src/lib/marketing/site-url.ts` membaca `SITE_URL` lalu
`ORDER_BASE_URL` untuk canonical, `robots.txt`, `sitemap.xml`, dan tautan struk. Perubahan kode hanya
teks kontak, default URL aplikasi Counter (Android), dan fixture teks WhatsApp.

## 4. Email

`jamal@servana.id` dipakai di halaman legal (11 tempat) dan footer, tetapi **mailbox-nya belum ada**.
Record MX/SPF/DMARC sudah menunjuk ke mail server neohosting (`103.125.180.24`; IMAP 993 dan submission
587 menjawab), namun cPanel menolak Add Domain `servana.id`:

```
Error: (XID 5xepep) A DNS entry for 'servana.id' already exists.
You must remove this DNS entry from this server or all servers in the DNS cluster to proceed.
```

Zona `servana.id` masih terdaftar di DNS cluster neohosting (SOA `ns1.neohosting.id`). Zona itu harus
dihapus lewat WHM atau support Biznet Gio dulu; zona `jamalullail.id` tidak boleh disentuh. Setelah
mailbox ada, aktifkan DKIM di panel hosting dan pasang TXT-nya di Cloudflare.

Kalau nanti email transaksional ingin dikirim dari `noreply@servana.id`, domain itu harus diverifikasi di
Resend (DKIM + CNAME `rsend`/`send`) dan SPF di atas perlu tambahan include Resend. Untuk sekarang
`CRM_EMAIL_FROM` tetap `Servana <noreply@instantserver.dev>`.

## 5. Verifikasi (2026-11-09, setelah host lama dicabut)

```
https://servana.id/                     200   cert CN=servana.id
https://www.servana.id/                 200   cert CN=www.servana.id
servana.jamalullail.id                  503   (resolve paksa ke 127.0.0.1: tidak ada router)
DNS servana.jamalullail.id              0 record (authoritative Cloudflare)

/  200   /counter 200   /admin 307
/kebijakan-privasi 200   /syarat-ketentuan 200   /refund-pembatalan 200
/robots.txt 200   /sitemap.xml 200

canonical  → https://servana.id
sitemap    → 0 kemunculan jamalullail
/media/<key>.webp                      → 200 image/webp
/_next/image?url=<servana.id/media…>   → 200 image/jpeg
/kebijakan-privasi                     → 11× jamal@servana.id, 0× hello@jamalullail.id
```

## 6. Rollback

`servana.id` sekarang satu-satunya domain utama, jadi rollback normal tidak diperlukan. Kalau benar-benar
harus kembali ke `jamalullail.id`: buat ulang record A `servana.jamalullail.id`, kembalikan `domains` app
dan tiga env, deploy dua kali (lihat jebakan build-arg), lalu kembalikan `DOMAIN` di `ci.yml`.
