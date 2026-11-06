# ORD-12 / ORD2-06 — eval ulang pembaca AI order (setelah #946 merged)

Dijalankan Hermes, 6 Nov 2026 22:14–22:22 WIB.

## Metode (sama dengan run #935)

- Kode: `origin/main` `b2d6b0b3` — saat eval berjalan itu commit yang dipakai produksi (container `ke4wbvhinavug5x1j9nrfzlr-20261106T150718`, deploy 22:07 WIB, healthy). Sesudahnya `main` maju ke `3bb33507` (#949, CRM; bukan jalur pembaca order).
- Skrip: `scripts/wa-order-eval.mts` (jalur nyata: `buildOrderRequest` + `validateReading`), dijalankan di host runner, bukan di container — image standalone tidak punya `scripts/` atau tsx.
- Env model produksi dari container: `AI_ORDER_MODEL=claude-haiku-5-5`, `AI_ANTHROPIC_BASE_URL=https://kenari.id`, kunci container. `DATABASE_URL` produksi, hanya baca.
- Menu: `--merchant nostro-cafe --store TBT` (165 item, nama kembar, ejaan salah).
- 40 kalimat identik dengan run #935 (`ord12-kalimat.txt`).
- Tidak menulis apa pun: `orders` 2 jam terakhir **0** baris, `wa_ai_quota` **0** baris sesudah run.

## Hasil

```
{"summary":true,"count":40,"ok":32,"unclear":8,"failed":0,
 "avgLatencyMs":1965,"p95LatencyMs":3459,
 "tokens":{"input":327970,"output":5921}}
```

Sebelumnya (#935, kode `2f18bc16`): 36 ok, 4 unclear, 0 failed, avg 1319 ms, p95 1513 ms.
Latensi naik karena box sedang memuat (build/deploy berjalan bersamaan); masih jauh di bawah batas 20 s.

Dijalankan **dua kali** (22:14 dan 22:26 WIB) untuk memeriksa kestabilan — riwayat model ini pernah berubah antar-run:

```
run 2: ok 32, unclear 8, failed 0, avg 1667 ms, p95 2352 ms
```

Hasil kedua identik kalimat per kalimat dengan run pertama; satu-satunya beda kosmetik: `cancel aja` di run 2 juga mencatat `unmatched: ["cancel aja"]`. Jadi 8 `unclear` di bawah bukan variasi run.

Satu baris per kalimat: `ord12-eval-hasil2.jsonl` (baris 1 `model_configured`, baris terakhir ringkasan).

## Temuan #935 yang tertutup

| # | Sebelum | Sekarang |
| --- | --- | --- |
| a | `100 porsi` dibaca `99`, status ok | `Chicken Mentai x100`, `Espresso x100` — dua-duanya benar |
| b | `satu espresso` → `other_language`, tanpa baris | `Espresso x1`, intent `order` |
| c | `1 pain au chocolat` hilang tanpa jejak (pesanan separuh dianggap selesai) | `Almond Croissant x1` + `unmatched: ["pain au chocolat"]` → tamu ditanya |
| d | `satu cappuccino` → `Hot Cappucinno Large` (ukuran dikarang); `pesen 1 teh` → `Camomile Reguler` (ditebak dari 8 teh) | dua-duanya `unclear` dengan kata tamu, tamu ditanya |
| e | `pesen 0` pernah keluar `qty 1` | `unclear`, sama dengan run ini |
| f | `cancel aja` → `unclear` | tetap `unclear` — pembatalan satu pesan ditangani lapisan percakapan sebelum reader (ADR-106 bagian f), bukan reader |

Tidak ada pesanan yang diterima dengan item, jumlah, ukuran, atau harga yang salah di run ini. Itu tujuan perbaikannya.

## Sisa yang perlu diputuskan (bukan blocker, tapi terlihat tamu)

1. **Pertanyaan tambahan yang tidak perlu** — item sudah masuk, tapi tamu tetap ditanya:
   - `pesen chicken sambal matah satu, sama nasi` → `Chicken Sambal Matah x1`, `Rice` **tidak** masuk baris, tamu ditanya "nasi" padahal Rice ada di menu.
   - `dimsum mentai sama dory mentai, masing-masing 1` → dua baris benar, tamu tetap ditanya `"masing-masing 1"`.
   - `1 caramel machiato 1 caramel machiato large` → hanya Large masuk, tamu ditanya `"1 caramel machiato"` (baris regular tertahan sampai tamu menjawab).
   - `1 chicken curry fried rice, pedesnya jangan terlalu` → catatan dibuang lalu ditanyakan sebagai item (`"pedesnya jangan terlalu"`). Ini efek samping yang sudah dicatat ADR-106, tapi kalimat "Yang ini belum masuk ke pesanan" menyesatkan untuk sebuah catatan.
2. **`dua air putih` → `unclear`** padahal `Mineral Water` ada di menu (run #935 membacanya `Mineral Water x2`), stabil di dua run. Kata tamu tidak dianggap menamai menu itu, jadi pertanyaannya muncul; aman (tamu ditanya), hanya tidak ramah. Kandidat perbaikan prompt/daftar sinonim, bukan regresi pemeriksaan.
3. **`kak mau pesan 2x cafe latte` → `unclear` dengan `unmatched` ganda** (`["cafe latte","cafe latte"]`), stabil di dua run. Pertanyaannya benar (menu punya Hot/Ice × Large/Reguler), tapi kata yang sama muncul dua kali.

## Batas bukti

- Dua putaran, bukan tiga. Keduanya sepakat; model ini pernah turun di putaran ketiga (glm), jadi perbaikan berikutnya tetap perlu diuji ulang.
- Putaran kedua (22:26 WIB): `ord12-eval-hasil2-putaran2.jsonl`.
- 40 kalimat ini set yang sama dengan #935; tes 10 pesan dari ponsel (QA) menguji jalur WhatsApp yang sebenarnya, termasuk balasan dan tautan bayar, yang tidak dicakup skrip ini.
- `AI_ORDER` untuk tamu tetap mati: `wa_order_settings` 0 baris.
