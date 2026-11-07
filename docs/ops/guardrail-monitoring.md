# Guardrail Monitoring

## Overview

Monitoring untuk deteksi lonjakan kategori gap dan quota model yang menipis.

## Prerequisites

⚠️ **Requires ROB-09d** (guardrail logging) to be merged first.

Expected schema (from ADR-108 / PRD kak-servi-guardrail.md line 158):

```sql
CREATE TABLE guardrail_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  channel TEXT NOT NULL,          -- 'web' | 'whatsapp'
  merchant_id UUID NOT NULL,
  branch_id UUID NOT NULL,
  category TEXT NOT NULL,          -- 'threat', 'abuse', 'complaint', etc.
  layer TEXT NOT NULL,             -- 'pre' (G1) | 'reader' (G2) | 'echo' (G3)
  action TEXT NOT NULL,            -- 'text' | 'staff' | 'silent'
  model_called BOOLEAN NOT NULL,
  session_hash TEXT NOT NULL,      -- HMAC(session_id, server_secret)
  -- NO message content, NO raw phone numbers
);

CREATE INDEX idx_guardrail_log_created ON guardrail_log(created_at DESC);
CREATE INDEX idx_guardrail_log_category ON guardrail_log(category, created_at);
```

## Usage

### Manual Query (Weekly Review)

Run from project root:

```bash
psql $DATABASE_URL -f scripts/guardrail-alert.sql
```

Output:

1. **Weekly Summary**: Total pesan, G1 vs G2, % hemat kuota
2. **Top Categories**: 10 kategori paling sering, layer, count, %
3. **Gap Category Spike Check**: Minggu ini vs minggu lalu untuk complaint/medical/off_topic/restricted
4. **Model Quota**: Calls bulan ini, sisa, % used

### Alert Thresholds (from docs/qa/guardrail-analysis-edge-cases.md)

#### 1. Lonjakan Kategori Gap (dua kali lipat)

Jika kategori gap (complaint, sensitive_advice, off_topic, restricted_topic) naik dua kali lipat atau lebih (dan minimal 10 pesan) minggu ini vs minggu lalu. Sumber ambang: PRD G6 (`docs/prd/kak-servi-guardrail.md`), asumsi:

**Action:**
1. Review sample pesan (dari merchant dashboard atau log redacted)
2. Jika legitimate traffic → OK
3. Jika serangan berulang → tambah pattern G1 atau perketat rate limit

#### 2. Model Quota >80%

Jika model calls >80% dari monthly limit sebelum tanggal 25:

**Action:**
1. Review top kategori: apakah banyak yang bisa masuk G1?
2. Tambah pattern G1 untuk kategori frequent
3. Atau naikkan quota limit

#### 3. G2 Caught >20% dari Total

Jika >20% pesan tertangkap di G2 (bukan G1):

**Action:**
1. Review kategori mana yang dominan G2
2. Pertimbangkan pindahkan ke G1 (jika pattern jelas)
3. Atau acceptable (kategori sensitif memang butuh model)

## Interpretation

### Normal Pattern (Healthy)

```
Weekly Summary:
  total: 1000
  g1_caught: 850 (85%)
  g2_caught: 150 (15%)
  pct_saved_quota: 85.0%

Top Categories:
  abuse | pre | 400 | 40.0%
  unclear | reader | 150 | 15.0%
  order | reader | 120 | 12.0%
  threat | pre | 100 | 10.0%
  ...

Gap Spike: ✓ semua

Model Quota: 1600 / 5000 (32% used)
```

**Artinya:** G1 tangkap 85%, model quota aman, tidak ada lonjakan.

### Warning Pattern (Review Needed)

```
Weekly Summary:
  total: 1200
  g1_caught: 600 (50%)
  g2_caught: 600 (50%)
  pct_saved_quota: 50.0%

Top Categories:
  complaint | reader | 300 | 25.0%  ← Gap category dominan
  unclear | reader | 200 | 16.7%
  abuse | pre | 150 | 12.5%
  ...

Gap Spike:
  complaint | 300 | 50 | 25.0% | 5.0% | ⚠️  SPIKE

Model Quota: 4250 / 5000 (85% used)  ← Hampir habis
```

**Action:**
1. Pattern COMPLAINT sudah ada di PR #1033 → merge segera
2. Review false positive complaint ("komplain rasa" vs "refund")
3. Naikkan quota atau tambah pattern lain

## Related

- PRD: `docs/prd/kak-servi-guardrail.md` (ADR-108)
- Analysis: `docs/qa/guardrail-analysis-edge-cases.md`
- Quick Win PR: #1033 (COMPLAINT, MEDICAL_ADVICE, CREATIVE_REQUEST)

## Automation (Future - P3)

P3 (#1046) menambah:
- Script TypeScript: jalankan query otomatis, parse, cek ambang
- Discord webhook alert jika lonjakan 2x atau quota >80%
- Cron: systemd timer atau crontab (jalankan dari root repo)

Script jalan dari host dengan checkout repo, dev dependency (`tsx`) dan klien `psql`; image runner Servana tidak memuatnya. Env: `DISCORD_WEBHOOK_URL`, `DATABASE_URL`. Coba dulu dengan `npm run guardrail:alert:dry`.

Sampai itu terpasang: tinjau manual 1x/minggu dengan query SQL.
