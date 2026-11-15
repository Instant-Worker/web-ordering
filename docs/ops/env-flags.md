# Environment variables that switch behaviour

Audit of 2026-11-15 (code on `development`). Secrets and plain addresses are not listed here; `.env.example`
documents those. This page covers every variable, plus the PostHog flags, that turns something on or off or
changes a limit. Values in Coolify are not in the repository, so the "Where it should live" column is a
recommendation, not a record of what is set.

Verdicts: **keep** (infrastructure or a sensible kill switch), **move** (owner would rather set it in Servana
Admin or Studio), **remove** (dead or superseded, needs the step in the last column), **agent** (belongs to the
Agentic thread, not touched here).

## Switches

| Variable | What it does | Code | Verdict | Note |
| --- | --- | --- | --- | --- |
| `MIGRATE_ON_START` | `true` applies pending migrations when the server starts | `src/server/db/migrate-on-start.ts` | keep | Infrastructure. Set on dev and prod (ADR-031). |
| `COUNTER_LIVE` | `off` stops the Counter live socket; Counter polls every second | `src/instrumentation.ts` | keep | Kill switch. |
| `COUNTER_LIVE_PORT` | Local port of that socket, default 3901 | `src/lib/counter/live-port.ts` | keep | Infrastructure. |
| `TRUSTED_PROXY_HOPS` | How many proxies append to `X-Forwarded-For` | `src/server/http/client-ip.ts` | keep | Security; default 1 fits Coolify. |
| `CRM_MESSAGE_SENDER` | `off` stops the fake sender in development | `src/server/crm/providers/index.ts` | keep | Development only; production is already off without credentials. |
| `EMAIL_RECEIPTS` | Platform master switch for struk by email (`on`) | `src/server/crm/receipt-email.ts` | move | Per-merchant switch already exists in Studio; the platform switch belongs in Servana Admin. |
| `EMAIL_DAILY_LIMIT`, `EMAIL_RECEIPT_RESERVE` | Daily email budget (Resend free plan), struk reserve | `src/server/crm/email-budget.ts` | move | Platform limits; Admin setting when the plan changes. |
| `WA_PROMO_DAILY_LIMIT`, `WA_PROMO_WARMUP`, `WA_PROMO_GAP_SECONDS`, `WA_PROMO_HOURS` | Anti-ban guards for WhatsApp promos | `src/server/crm/wa-guard.ts` | keep | Merchants must not change these (ADR-071); empty means the owner's defaults. Four variables nobody sets; could be one Admin page later. |
| `AI_DAILY_LIMIT_PER_MERCHANT` | AI calls per merchant per day, default 100 | `src/server/limits.ts` | move | ADM-06 already plans per-merchant quotas that admin can top up. |
| `AI_MENU_MODEL`, `AI_TEXT_MODEL`, `AI_ORDER_MODEL` | Model names per AI feature | `src/server/ai/*` | keep | Changing a model is a deploy-level choice. `AI_ORDER_MODEL` empty turns the WhatsApp order chat off. |
| `AI_ANTHROPIC_BASE_URL` | Alternative API address (Kenari) | `src/server/ai/*`, `src/server/agent/model.ts` | keep | Was missing from `.env.example`; added. |
| `SINGAPAY_ENVIRONMENT` | `sandbox` (default) or `production` for the web app's own Singapay config | `src/server/payments/singapay/config.ts` | keep | Was missing from `.env.example`; added. See the Singapay row below. |
| `PAY_ENVIRONMENT` | `sandbox` or `live` for Servana Pay | `services/pay/src/mode.ts` | keep | Safety gate: production Pay refuses to start without `live`. |
| `AGENT_MERCHANT_SLUGS`, `AGENT_DAILY_LIMIT_PER_MERCHANT`, `AI_AGENT_MODEL` | Agent override list, daily limit, model | `src/server/agent/*`, `src/server/limits.ts` | agent | The Agentic thread is replacing the slug list with the admin switch. Leave them. |

## PostHog flags (not environment variables)

All three default to on when PostHog is unreachable, so an outage changes nothing.

| Flag | What it does | Verdict |
| --- | --- | --- |
| `studio-ai-assist` | Hides Studio AI helpers | keep, kill switch |
| `crm-background-jobs` | Pauses the CRM minute tick | keep, kill switch |
| `payments-background-jobs` | Pauses the payment expiry sweep | keep, kill switch |

## Candidates to remove (need a decision)

| Item | Why | What it needs |
| --- | --- | --- |
| `SINGAPAY_*` in the web app, `src/app/api/payments/singapay/notification` | First slice from before Servana Pay (PAY-06a). It only verifies a signed notification and changes nothing. Servana Pay owns the Singapay adapter now. | Confirm the Singapay dashboard notification URL points at Pay, then delete the route and `src/server/payments/singapay/`, and unset the variables on Coolify. |
| `scripts/esb-menu-reset.mts`, `src/server/seed/esb-menu.ts`, `ESB_RESET_*` | ESB is not used (ADR-102). The script wipes every merchant, so it is a risk, not a tool. | Owner go-ahead to delete. |
| `QONTAK_WHATSAPP_NUMBER`, `QONTAK_*`, `WHATSAPP_CLOUD_*`, `CRM_WHATSAPP_PROVIDER` | Read nowhere since OpenWA-only (ADR-073). | Unset on Coolify if still present (operator). |
| `WA_PAY_LINK` | Appears only in an old plan; no code reads it. | Unset on Coolify if present (operator). |
