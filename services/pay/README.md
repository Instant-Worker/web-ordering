# Servana Pay

Service pembayaran mandiri lintas payment gateway (`docs/prd/payment-service.md`, ADR-112). Paket ini berdiri sendiri: tidak mengimpor apa pun dari `src/` web-ordering dan tidak masuk image Docker aplikasi. Letaknya di repo ini sementara; boleh dipindah ke repo sendiri dengan `git subtree split --prefix=services/pay`.

Payment gateway belum disetujui: hanya sandbox, tidak ada uji pembayaran nyata, tidak ada kunci di repo (semua dari variabel lingkungan).

Singapay lewat Pay: QRIS, virtual account (`va_bca`, `va_bni`, ... 12 bank) dan e-wallet (`ewallet_ovo`, `ewallet_shopeepay`, `ewallet_dana`). Kartu belum ada (Singapay meminta nomor kartu lewat server kita; menunggu keputusan owner, #1426).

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

`services/pay/Dockerfile` (build context `services/pay`, bukan akar repo, karena `.dockerignore` akar mengecualikan `services`). Port 8080, `npm start`; jalankan `npm run migrate` sekali sebelum start. `SINGAPAY_ENVIRONMENT` (`sandbox` atau `production`) menentukan host gateway yang dipakai; nilai lain ditolak saat start.

## Outgoing webhooks (PAY-04b)

Set `PAY_SECRETS_KEY` (32 random bytes, base64) so signing secrets can be stored encrypted; without it `POST /v1/subscriptions` answers 503 and nothing is sent. The worker in `main.ts` sends due deliveries every 15 seconds.
