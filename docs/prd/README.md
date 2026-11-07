# PRD Servana

PRD per layanan dan fase. Dibaca dan diperbarui oleh owner, PM, dan semua agent (Hermes, Codex, Claude). `docs/ROADMAP.md` tetap satu tempat untuk peta semua fase, keputusan, dan nomor ADR; PRD di sini memuat rincian per fitur. Keduanya diperbarui bersama pada setiap progres atau keputusan.

## Daftar

| Berkas | Isi | Status fase |
| --- | --- | --- |
| [situs-publik.md](situs-publik.md) | Landing page, komparasi jenis alat, harga segera hadir, halaman legal | Berjalan sejak 6 Nov 2026 |
| [ordering-fase-2.md](ordering-fase-2.md) | Rekonsiliasi QRIS, order WhatsApp dengan agen AI, edit massal, tema, PB1 | Berjalan sejak 3 Nov 2026 |
| [servana-robot.md](servana-robot.md) | Kak Servi: asisten AI order di QR order dan WhatsApp, menu Studio, tab Uji coba, upselling terukur | Direncanakan sejak 7 Nov 2026 |
| [kak-servi-kustomisasi-web.md](kak-servi-kustomisasi-web.md) | Kak Servi web: pilihan wajib dan kustomisasi berjenjang, uji persona (penelusuran, bukan uji pengguna), rekomendasi pola | Disetujui owner, dikerjakan sebagai ROB-03b (7 Nov 2026) |
| [kak-servi-riset-benchmark.md](kak-servi-riset-benchmark.md) | Kak Servi: riset praktik terbaik, pembanding, persona simulasi (bukan wawancara), rekomendasi R1 sampai R8 | Dokumen, 7 Nov 2026 (ROB-08) |
| [kak-servi-guardrail.md](kak-servi-guardrail.md) | Kak Servi: guardrail (filter masukan, niat diperluas, teks penolakan, eskalasi, log, 90 kalimat uji), ADR-108 | Disetujui, 7 Nov 2026 (ROB-09) |
| [fase-3.md](fase-3.md) | Fase 3 awal: layar dapur (KDS) dan prediksi penjualan; hanya persiapan sampai gerbang G2 | Direncanakan sejak 7 Nov 2026 |
| [crm-fase-2.md](crm-fase-2.md) | CRM lewat WhatsApp, `chooseSender`, ulasan Google, kanal ganda, undangan staf lewat email | Berjalan |
| [ordering-fase-1.md](ordering-fase-1.md) | Resep, laba rugi, anomali, ringkasan WA, bayar di kasir, PIN manajer, onboarding, cabang; daftar sebelum peluncuran | Hampir selesai |
| [crm-fase-1.md](crm-fase-1.md) | CRM 5 tab, struk WA, kasir cari pelanggan, stempel, OpenWA, email | Selesai, tinggal uji email dan prod |
| [ordering-fase-0.md](ordering-fase-0.md) | Fondasi Order, Studio, Counter, pembayaran, ESB (ESB dimatikan 6 Nov 2026, ADR-100) | Selesai |

Fase 3 (jaringan besar) baru punya PRD untuk dua kandidat (`fase-3.md`); peta awalnya ada di `docs/ROADMAP.md` bagian 8.

## Isi setiap PRD

1. Ringkasan, 2. Tujuan dan metrik, 3. Persona, 4. Ruang lingkup (termasuk dan tidak), 5. Keputusan yang berlaku, 6. Matriks progres per fitur, 7. Desain di Figcraft, 8. Rincian per fitur, 9 dan seterusnya (nomornya dapat berbeda per fase): risiko, pertanyaan terbuka, dan bagian khusus fase, lalu cara memperbarui dan riwayat perubahan.

Tiap fitur punya satu kartu dengan ID tetap (`ORD2-01`, `CRM1-03`, dst.) dan tabel dimensi: **status keseluruhan, progres kode (issue, PR, migrasi, ADR), unit test, automation/E2E, QA manual, desain (Figcraft), deploy dan uji prod, dokumen**. Di bawah tabel: keputusan produk, risiko, pertanyaan terbuka, langkah berikutnya, pemilik. Rujuk fitur lewat ID itu di PR, issue, dan pesan.

## Sumber status

Status diambil dari: `origin/main`, PR dan issue di GitHub, berkas tes di `tests/` dan `e2e/`, laporan QA di `/mnt/project-files/servana-qa/` (`flow/00-daftar-flow.md`, `laporan/`), rencana di `docs/plans/`, ADR di `docs/DECISIONS.md`. Riset persona (1000 persona, **simulasi**, bukan survei nyata) di `/mnt/project-files/servana-prd/`. Selalu sebut "simulasi" saat mengutipnya.

## Penanda tautan Figcraft

Di bagian "Desain di Figcraft" ada penanda seperti `{{FIG:CRM}}`. Itu sengaja: nilainya adalah tautan hanya-lihat yang memuat token, dan nilai itu hanya ada di `/mnt/project-files/servana-design/figcraft-tautan.md` (bagian dengan nama halaman yang sama) dan di salinan PRD `/mnt/project-files/servana-prd/prd/`, tempat penandanya sudah diganti tautan. Jangan menyalin tautan ke repo.

## Status ditulis sebagai fakta

Sel "Progres kode" memuat nomor PR, issue yang ditutup atau dirujuk, terbuka atau merge (dengan merge commit), dan head SHA saat baris ditulis. Label GitHub (`review:approved`, `do-not-merge`) tidak ditulis karena berubah beberapa kali sehari; cukup kata seperti "menunggu QA smoke". ADR yang baru ada di PR terbuka ditulis "ada di PR #N (belum merge)" dan selnya "Sebagian". Jalur berkas `servana-*` ada di `/mnt/project-files/`, bukan di repo.

## Desain

Semua desain aktif di Figcraft (https://figcraft.instantserver.dev/). Setiap PRD memuat nama halaman dan frame per fitur. Tautan hanya-lihat memuat token, jadi hanya ada di `/mnt/project-files/servana-design/figcraft-tautan.md` dan salinan PRD di `/mnt/project-files/servana-prd/prd/`, bukan di repo.
