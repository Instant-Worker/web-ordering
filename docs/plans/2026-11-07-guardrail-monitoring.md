# ROB-09i: Guardrail Alert Query

## Problem

PR #1033 menambah 3 pattern G1 (COMPLAINT, MEDICAL_ADVICE, CREATIVE_REQUEST). Tanpa monitoring, tidak tahu:
- Apakah ada lonjakan kategori gap?
- Pattern mana paling sering kena?
- Model quota habis kapan?

## Research

Dari `docs/qa/guardrail-analysis-edge-cases.md` baris 367-370:
- Alert: lonjakan kategori gap 2x minggu ini vs minggu lalu → review
- Alert: model quota habis sebelum akhir bulan → tambah filter G1

## Principles that apply

ADR-108: "Yang dicatat per pesan: kanal, merchant, cabang, kategori, lapisan penangkap (pre, reader, echo)"

## Desain (Figcraft)

Tidak ada layar. Query SQL manual untuk admin.

## Units

1. **Query file** (`scripts/guardrail-alert.sql`): 3 query
   - Weekly summary: total pesan, G1 vs G2, top kategori
   - Lonjakan check: kategori gap >5% minggu ini vs minggu lalu
   - Quota check: sisa model calls bulan ini

2. **Docs** (`docs/ops/guardrail-monitoring.md`)
   - Cara run query
   - Threshold alert
   - Action jika alert trigger

## Definition of Done

- [ ] Query return data 7/30 hari dari `guardrail_log`
- [ ] Docs explain cara run dan interpret
- [ ] Query bisa run manual: `psql -f scripts/guardrail-alert.sql`

## Verification

```bash
psql $DATABASE_URL -f scripts/guardrail-alert.sql
# Output: summary, lonjakan check, quota
```

## Rollout

Tanpa migrasi. Tabel `guardrail_log` belum ada di main (ROB-09d belum masuk); query baru bisa jalan setelah itu.

## Plan review

- **Scope:** Manual query, bukan cron otomatis (itu P3)
- **Trade-off:** Manual vs auto-alert, tapi cukup untuk minggu pertama
- **Defer:** Dashboard UI, cron automation, Slack alert
