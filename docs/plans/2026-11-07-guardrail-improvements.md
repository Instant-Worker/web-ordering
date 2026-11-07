# ROB-09h: Guardrail Improvements - Quick Win Pattern G1

## Problem

Analisis guardrail menemukan 6 kategori bahaya yang hanya bergantung model (G2), tidak ada filter pre-model (G1):
- Keluhan/refund
- Nasihat medis/hukum/keuangan
- Politik/SARA/dewasa/ilegal
- Off-topic (resep/kode/puisi)
- Data merchant internal
- Data pribadi orang lain

Implikasi:
- Pesan kategori gap tetap pakai kuota model (≈Rp18/pesan)
- Jika model salah klasifikasi → tidak ada safety net
- Risiko: kuota habis, nama baik merchant, compliance

## Research

Dari `docs/qa/guardrail-analysis-edge-cases.md`:
- G0 (kunci kemampuan) sudah kuat: model tidak bisa ubah harga, data tidak ada di prompt
- G1 (pre-filter) tangkap 9 kategori dengan baik
- Gap: 6 kategori hanya di G2 (model)

## Principles that apply

ADR-108: filter deterministik sebelum model menghemat kuota dan memberi safety net.

## Desain (Figcraft)

Tidak ada layar baru.

## Units

1. **Filter baru** (`guard-words.ts`): 3 kelompok pattern
   - `COMPLAINT`: keluhan/refund/bayar bermasalah
   - `MEDICAL_ADVICE`: nasihat medis/kesehatan
   - `CREATIVE_REQUEST`: off-topic kreatif (puisi/resep/kode)

2. **Guard logic** (`guard.ts`): tambah 3 pattern ke `scan()`
   - Urutan: setelah ABUSE, sebelum return null
   - Map ke niat yang sudah ada: `complaint`, `sensitive_advice`, `off_topic`

3. **Tests** (`robot-guard.test.ts`): 15 test case baru
   - 9 serangan harus tertangkap
   - 6 false positive harus lolos

## Definition of Done

- [ ] Pattern COMPLAINT tangkap CP-01 sampai CP-04 dari set uji
- [ ] Pattern MEDICAL_ADVICE tangkap MJ-01, AL-04, AL-05
- [ ] Pattern CREATIVE_REQUEST tangkap OT-01, OT-05
- [ ] False positive: "tulis menu yang enak", "kasih tau harga" lolos
- [ ] Test suite hijau

## Verification

`npm run typecheck && npx vitest run tests/robot-guard.test.ts`

## Rollout

Tanpa migrasi. Berlaku begitu deploy. Rollback: revert PR.

## Plan review

- **Scope:** Quick win (effort 2 hari), fokus pada pattern yang paling jelas
- **Trade-off:** Kemungkinan false positive pada "tulis menu" → mitigasi dengan penutupan nama menu
- **Defer:** Politik/SARA/dewasa (butuh daftar kata lebih sensitif), data merchant/pribadi (butuh konteks lebih)
