# Nama lain per menu di Studio (#1108)

## Problem

Server sudah menukar sinonim dengan nama menu sebelum pembaca (#1124, tabel `dish_synonyms`), tetapi tabelnya belum bisa diisi. Pemilik toko perlu satu tempat di Studio untuk menulis nama lain sebuah menu ("nasgor" untuk Nasi Goreng).

## Research

- Halaman menu: `src/app/admin/(app)/m/[merchant]/menu/[dishId]/page.tsx`. Bagian lain yang bukan bagian formulir utama (Servana Counter, Stok) adalah `<section className="admin-panel">` dengan form sendiri; pola aksi: `actions.ts` `run(...)` dengan izin `menu.write`, `InputError`/`MenuError` jadi pesan di form.
- `ActionForm` + `SubmitButton` (bukan `AutoSaveForm`): simpan otomatis akan menyimpan setengah ketikan dan menampilkan galat "terlalu pendek" saat pemilik baru mengetik.
- Server: `src/server/robot/synonyms.ts` (`applySynonyms`, `normalizeSynonym`), tabel `dish_synonyms` dengan `UNIQUE (merchant_id, synonym_norm)` dan FK `(merchant_id, dish_id)`.
- Catatan Hermes: nama lain yang mengawali nama menu ("es teh" untuk "Es Teh Manis") menggandakan kata bila tamu menulis nama lengkap.

## Principles that apply

`CLAUDE.md`: kueri berskop `merchant_id`, validasi di batas, tanpa migrasi bila bisa. `docs/CONTENT_STANDARDS.md`: teks Indonesia sehari-hari, galat menyebut yang salah dan satu langkah berikutnya. AGENTS.md: keadaan komponen (default, fokus, disabled, memuat, galat, sukses ditangani `ActionForm`).

## Desain (Figcraft)

Papan «Kak Servi #1108 sinonim dan chip cepat» di `servana-design/fase-berikutnya/README.md`; frame «ROB PANDUAN» dan «ROB TINJAUAN persona» (FigCraft Refactor UI Order, y=42000 ke bawah). Tautan bertoken hanya di `/mnt/project-files/servana-design/figcraft-tautan.md`. Persona adalah simulasi desainer, bukan uji pengguna. Bagian ini memakai komponen panel dan form Studio yang ada; belum ada screenshot dari pemilik toko sungguhan.

## Alur per persona

- **Pemilik:** membuka sebuah menu, melihat bagian «Nama lain untuk Kak Servi» di bawah Servana Counter, mengetik "nasgor, nasi goreng biasa", menekan «Simpan nama lain», melihat "Tersimpan". Kembali nanti, isian terisi nama yang tersimpan.
- **Manajer toko** (izin `menu.write`): sama. **Peran hanya baca:** isian terlihat tetapi nonaktif, tanpa tombol.
- **Tamu:** menulis "nasgor 2" di chat web; Kak Servi membacanya sebagai Nasi Goreng. Di WhatsApp belum berlaku.

## Kasus tepi

- Nama lain dipakai menu lain: ditolak dengan nama menu itu dan satu langkah ("hapus di sana dulu atau pilih kata lain").
- Nama lain sama dengan nama menu ini atau menu lain: ditolak (menu lain: tamu bisa salah dapat menu).
- Lebih dari 8: ditolak, pesan menyebut berapa yang harus dihapus.
- Kurang dari 2 atau lebih dari 40 huruf atau angka: ditolak dengan nama itu di pesan.
- Pengulangan dan entri kosong ("a,, A"): dibuang tanpa galat. Isian kosong menghapus semua nama lain.
- Awalan nama menu ("es teh" untuk "Es Teh Manis"): boleh; server tidak menggandakan kata bila tamu menulis nama lengkap (tes `tests/robot-synonyms.test.ts`).
- Dua simpan bersamaan untuk menu berbeda dengan kata sama: kunci unik memutuskan, yang kalah mendapat pesan "muat ulang dan pilih kata lain".
- Menu yang hanya pilihan di menu lain (`kind = modifier`): bagian tidak tampil dan server menolak.
- Menu dihapus: nama lain ikut terhapus (`ON DELETE CASCADE`).

## Units

1. **Layanan:** `src/server/menu/synonyms.ts` (`parseSynonyms`, `listDishSynonyms`, `saveDishSynonyms`, dengan audit `settings_audit_log`). Tes: `tests/menu-synonyms.test.ts`, `tests/menu-synonyms-db.test.ts` (database).
2. **Aksi dan layar:** `saveDishSynonymsAction` (izin `menu.write`, event `dish_synonyms_saved`), bagian di halaman menu.
3. **Penjaga awalan:** `applySynonyms` tidak menggandakan kata. Tes di `tests/robot-synonyms.test.ts`.
4. **Panduan dan kartu:** `docs/manual/ordering/kak-servi-nama-lain.md`, kartu ROB-11, satu baris ROADMAP.

## Definition of Done

- [ ] Pemilik dengan izin `menu.write` bisa menyimpan, mengubah, dan mengosongkan nama lain sebuah menu; peran hanya baca melihat isian nonaktif.
- [ ] Semua aturan di Kasus tepi ditegakkan di server dan pesannya menyebut yang salah dan langkah berikutnya.
- [ ] Aksesibilitas: isian punya label terlihat, teks bantuan terhubung lewat `aria-describedby`, galat dibacakan oleh `ActionForm`, tombol dapat dijangkau keyboard dan fokus terlihat, target sentuh Studio 48 px, kontras 4,5:1.
- [ ] Kueri berskop `merchant_id`; perubahan masuk log audit.
- [ ] Tidak ada migrasi baru.

## Verification

`npx tsc --noEmit`, eslint pada berkas yang berubah, `vitest run tests/menu-synonyms.test.ts tests/robot-synonyms.test.ts tests/form-fields.test.ts`, dan `tests/menu-synonyms-db.test.ts` dengan `TEST_DATABASE_URL`. Periksa halaman menu di 390 px dan 1280 px.

## Cara mengukur kemudahan

- Persentase balasan `unclear` pada kalimat satu sampai dua kata, sebelum dan sesudah toko mengisi nama lain (log guard dan panel Hasil).
- Berapa menu per toko punya nama lain dalam 7 hari setelah dirilis, dan berapa persen simpan yang ditolak (event `dish_synonyms_saved` dan penolakan `staff_action_rejected`).
- Pemilik baru mengisi nama lain untuk satu menu tanpa bantuan dalam 1 menit. Ambang diusulkan, diuji saat ada pengguna nyata.

## Rollout

Tanpa migrasi, tanpa env baru. Rollback dengan revert PR; baris yang sudah disimpan tetap ada dan tetap dipakai server.

## Plan review

Satu lintasan. Temuan: simpan otomatis tidak cocok untuk teks bebas, dipakai tombol simpan. Temuan: nama lain yang sama dengan nama menu lain membuat tebakan, ditolak. Temuan Hermes soal awalan nama menu diselesaikan di server (tidak menggandakan) dan dijelaskan di teks bantuan.
