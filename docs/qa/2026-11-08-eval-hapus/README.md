# Eval pembaca AI order — 12 kalimat hapus + 40 kalimat (setelah #1070)

Dijalankan Hermes, 8 Nov 2026, 08:02–08:09 WIB (dua putaran).

Sisa yang dicatat di PR #1070: model sungguhan belum pernah membaca dua belas kalimat hapus, dan evaluasi 40
kalimat belum dijalankan ulang di kode setelah maksud `remove` masuk.

## Metode

- Kode: `origin/main` `d9e666be`, worktree bersih di host (bukan container — image standalone tidak punya
  `scripts/` dan `tsx`). Container produksi `ke4wbvhinavug5x1j9nrfzlr-20261107T203759` (deploy 8 Nov 03:37 WIB)
  masih kode sebelum #1070; eval ini menguji kode yang akan dipasang, bukan yang sedang jalan.
- Skrip: `scripts/wa-order-eval.mts` (jalur nyata `buildOrderRequest` + `validateReading`).
- Env model produksi dari container: `AI_ORDER_MODEL=claude-haiku-5-5`, `AI_ANTHROPIC_BASE_URL=https://kenari.id`,
  kunci container. `DATABASE_URL` produksi, hanya baca, diakses lewat IP container (`djx0944sp6n6iwwqby0j5obz`).
- Menu: `--merchant nostro-cafe --store TBT` (165 item, nama kembar, ejaan salah) — sama dengan run sebelumnya.
- Kalimat: `kalimat-52.txt` = 12 kalimat hapus (`docs/qa/2026-11-07-hapus-item/kalimat-hapus.txt`) lalu 40 kalimat
  yang sama dengan run #935/6 Nov (`docs/qa/2026-11-06-ord12-eval-hasil2/ord12-kalimat.txt`), urutan tidak diubah.

## Hasil

```
putaran 1: {"count":52,"ok":37,"unclear":15,"failed":0,"avgLatencyMs":1336,"p95LatencyMs":1671,
            "tokens":{"input":448846,"output":7425}}
putaran 2: {"count":52,"ok":37,"unclear":15,"failed":0,"avgLatencyMs":1335,"p95LatencyMs":1670,
            "tokens":{"input":448846,"output":7438}}
```

- **40 kalimat yang lama: 32 ok, 8 unclear, 0 gagal — identik kalimat per kalimat dengan run 6 Nov**
  (`docs/qa/2026-11-06-ord12-eval-hasil2/`, 32/8/0). Delapan `unclear` itu sama persis: `0 porsi aja dulu ka`,
  `pesen 0 caramel machiato`, `kak mau pesan 2x cafe latte`, `satu cappuccino`, `teh tarik satu`, `cancel aja`,
  `pesen 1 teh`, `dua air putih`. Maksud `remove` tidak mengubah bacaan pesanan biasa.
- **12 kalimat hapus: 6 dibaca `remove`, 6 `unclear`, 0 gagal.** Tidak ada satu pun yang menghapus menu yang salah.
- Tiga kalimat beda antar-putaran, semuanya hanya potongan kata di `unmatched` (`tidak jadi dua cafe latte…`,
  `tolong hapus pesanan yang tadi`, `sebotol coca cola sama satu croissant`). Status, maksud, baris, dan menu yang
  dihapus sama di 52/52 kalimat.

| Kalimat | Putaran 1 dan 2 | Bacaan |
| --- | --- | --- |
| `hapus espresso` | ok | remove `Espresso` |
| `tidak jadi croissant almondnya` | ok | remove `Almond Croissant` |
| `espresso nya batal aja ka` | ok | remove `Espresso` |
| `hapus kopi susu dan chicken curry pfuff` | ok | remove `Kopi Susu Gula Aren`, `Chicken Curry Pfuff` |
| `hapus 1 caramel machiato` | unclear | menu ambigu (ejaan salah, beberapa varian), tamu ditanya |
| `hapus cappuccino` | unclear | menu punya beberapa cappuccino, tamu ditanya |
| `hapus es teh sama boba` | unclear | dua kata tidak ada di menu, tamu ditanya |
| `kurangi 1 espresso` | unclear | jumlah bukan hapus (aturan owner), tamu ditanya |
| `hapus 0 espresso` | unclear | «0» bukan hapus, tamu ditanya |
| `hapus semuanya, tidak jadi pesan` | unclear | tamu minta batalkan seluruh pesanan, dijawab «belum paham» |
| `tolong hapus pesanan yang tadi` | unclear | sama: permintaan batalkan pesanan, bukan hapus satu menu |
| `tidak jadi dua cafe latte, ganti satu black tea` | ok | order `Black Tea` x1; `cafe latte` masuk `unmatched` dan ditanya |

## Yang perlu diputuskan (bukan blocker)

1. **Membatalkan seluruh pesanan lewat kalimat bebas** (`hapus semuanya`, `tolong hapus pesanan yang tadi`) berhenti
   di «belum paham», bukan diarahkan ke *BATAL*. Kata *BATAL*/`cancel aja` sudah ditangani lapisan percakapan
   sebelum pembaca (ADR-106 bagian f); kalimat bebas seperti ini belum. Kandidat: kenali di lapisan percakapan,
   bukan di prompt pembaca.
2. **`ganti` setengah terbaca**: `tidak jadi dua cafe latte, ganti satu black tea` menambah Black Tea dengan benar
   dan menanyakan cafe latte, jadi dua balasan — aman, tetapi tamu yang berniat menukar tidak melihat barisnya
   hilang.

## Batas bukti

- Dua putaran, bukan tiga. Keduanya sepakat per kalimat selain tiga potongan `unmatched` di atas.
- Skrip ini menguji pembaca model saja. Balasan WhatsApp (empat teks `hapus*`, ringkasan ulang, tautan bayar) diuji
  lewat tes percakapan dan belum lewat pesan sungguhan ke nomor uji.
- `AI_ORDER` untuk tamu tetap mati; eval tidak menyalakan apa pun.

## Bukti tidak menulis apa pun

```sql
select (select count(*) from orders where placed_at > now() - interval '2 hours'),
       (select count(*) from wa_ai_quota);
```

`0|0` sesudah kedua putaran (dibaca 08:12 WIB).

Satu baris per kalimat: `eval-52-putaran1.jsonl`, `eval-52-putaran2.jsonl` (baris 1 `model_configured`, baris
terakhir ringkasan).
