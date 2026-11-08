# ROB-09j: Guardrail Alert Automation

## Problem

PR #1043 punya query SQL untuk deteksi lonjakan kategori gap dan quota menipis, tapi masih manual review. Butuh automation:
- Run query setiap hari
- Alert ke Discord jika threshold trigger
- Tidak perlu ingat run manual

## Research

Dari `docs/ops/guardrail-monitoring.md`:
- Alert threshold: lonjakan >50%, quota >80%, G2 caught >20%
- Action playbook sudah ada

## Principles that apply

ADR-108: monitoring kategori gap untuk deteksi serangan atau pattern baru.

## Desain (Figcraft)

Tidak ada layar. Cron job background + Discord notification.

## Units

1. **Alert script** (`scripts/guardrail-daily-alert.ts`)
   - Run query dari `guardrail-alert.sql`
   - Parse output
   - Check threshold
   - Send Discord webhook jika alert

2. **Cron config** (`package.json` script + systemd timer atau Heroku Scheduler)
   - Run setiap hari jam 09:00 WIB (02:00 UTC)
   - Env: `DISCORD_WEBHOOK_URL`

3. **Docs update** (`docs/ops/guardrail-monitoring.md`)
   - Setup cron
   - Discord webhook config

## Definition of Done

- [ ] Script run query SQL dan parse output
- [ ] Alert Discord jika lonjakan >50% atau quota >80%
- [ ] Cron setup di docs (manual atau CI)
- [ ] Dry-run test lolos

## Verification

```bash
# Dry run (mock data)
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/... \
  npm run guardrail:alert:dry

# Real run (production DB)
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/... \
  npm run guardrail:alert
```

## Rollout

Manual setup cron di production box atau Heroku Scheduler.

## Plan review

- **Scope:** Discord webhook, bukan Slack (lebih simple)
- **Trade-off:** Cron manual setup vs CI-driven (defer CI integration)
- **Defer:** Dashboard UI (itu butuh full Next.js page)
