# Servana Pay

Service pembayaran mandiri lintas payment gateway (`docs/prd/payment-service.md`, ADR-112). Paket ini berdiri sendiri: tidak mengimpor apa pun dari `src/` web-ordering dan tidak masuk image Docker aplikasi. Letaknya di repo ini sementara; boleh dipindah ke repo sendiri dengan `git subtree split --prefix=services/pay`.

Payment gateway belum disetujui: hanya sandbox, tidak ada uji pembayaran nyata, tidak ada kunci di repo (semua dari variabel lingkungan).

## Menjalankan

```
cd services/pay
npm ci
PAY_DATABASE_URL=postgres://... npm run migrate
npm run dev            # http://localhost:8080/healthz
TEST_DATABASE_URL=postgres://... npm run check
```

- `openapi.yaml`: kontrak API `/v1`.
- `db/migrations/`: migrasi SQL; migrasi yang sudah berlaku tidak diedit, perubahan = berkas baru.
- Uang adalah integer rupiah (`bigint`); setiap kueri merchant berlingkup `merchant_id`.

## Image

`services/pay/Dockerfile` (build context `services/pay`, bukan akar repo, karena `.dockerignore` akar mengecualikan `services`). Port 8080, `npm start`; jalankan `npm run migrate` sekali sebelum start. Tanpa `NODE_ENV=production`: proses menolak jalan di production selama belum ada adapter gateway nyata.
