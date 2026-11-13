# Two environments: production and development

Servana runs twice from the same code: **`servana.id`** for customers and **`dev.servana.id`** for
trying a change before it reaches them. Since 2026-11-12 every merge to `development` lands on dev, and
`main` is production (issue #1264, #1265).

## Opening a pull request

```bash
gh pr create --base development   # product work: lands on dev.servana.id
gh pr create --base main          # the release PR: development -> main, lands on production
```

`PR hygiene` accepts those two bases and nothing else. A PR into `main` from a branch other than
`development` is allowed (hotfix) and gets a notice saying so.

## What runs where

| | production | development |
| --- | --- | --- |
| Public host | `servana.id`, `www.servana.id` | `dev.servana.id` |
| Branch that deploys it | `main` | `development` |
| Coolify project → environment | Web Ordering → `production` | Web Ordering → `development` |
| Coolify app | `servana` | `servana-dev` |
| Image | `127.0.0.1:5000/web-ordering:latest` | `127.0.0.1:5000/web-ordering:dev` |
| Database | `servana-postgres` | `servana-postgres-dev` |
| Media bucket | `servana-media` (Garage key `servana-app`) | `servana-media-dev` (Garage key `servana-dev`) |
| Sentry environment | `production` | `development` |

Both are `dockerimage` apps: the image is built on this box by `scripts/deploy-coolify.sh` and pushed to
the local registry, because the repository is private and the organisation has deploy keys disabled.
Coolify itself never clones the repo.

## How a change travels

```
feature branch ──PR──▶ development ──(auto merge)──▶ CI on development ──▶ dev.servana.id
                                         │
                                         └──release PR──▶ main ──(auto merge)──▶ CI on main ──▶ servana.id
```

1. **PR into `development`.** Review, `CI Report` and `PR hygiene` gate it exactly as before; `Auto
   merge` merges it into `development`, which deploys dev. Nothing a customer sees has changed yet.
2. **Check it on dev.** The dev database is empty and independent, so migrations run there first
   (`MIGRATE_ON_START=true`) and a broken migration shows up before production.
3. **Release PR `development` → `main`.** One PR carrying the whole batch. It follows the same review
   rules; merging it is the release decision, and it deploys production.
4. **Hotfixes** may target `main` directly when the owner asks for one; `PR hygiene` says so as a
   notice rather than failing.

`workflow_dispatch` on any branch deploys **development only** — that is how a branch is tried on dev
without merging it.

## What differs between the two

The whole difference is configuration, not code:

- `SITE_URL` and `ORDER_BASE_URL` → the host that serves that environment (canonical link, sitemap,
  receipt links, `remotePatterns` in `next.config.ts` — all baked at build time).
- `STORAGE_PUBLIC_BASE_URL` and `STORAGE_S3_BUCKET` → that environment's media.
- `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `DATABASE_URL`, `CRM_CRON_SECRET`, `PAYMENT_SECRETS_KEY`.

Empty on purpose in development: `RESEND_*`, `OPENWA_*`, `SINGAPAY_*`, `NEXT_PUBLIC_POSTHOG_KEY`. Dev
must not send email or WhatsApp to real customers and must not pollute analytics; the CRM channels
correctly report themselves as `off` there. Fill one in only when a change needs it, and say so in the
PR — a dev deployment that can message customers is a bug, not a feature.

## Verifying a deploy

CI proves it, and the same checks are worth knowing by hand:

```bash
for host in servana.id dev.servana.id; do
  curl -s -o /dev/null -w "$host / %{http_code}\n"      --resolve $host:443:127.0.0.1 https://$host/
  curl -s -o /dev/null -w "$host /counter %{http_code}\n" --resolve $host:443:127.0.0.1 https://$host/counter
  curl -s -o /dev/null -w "$host /admin %{http_code}\n"  --resolve $host:443:127.0.0.1 https://$host/admin
done
```

`scripts/deploy-coolify.sh` does this and two more things the endpoints cannot show: it waits for the
container carrying **the image just built** (Coolify rolls back on a failed healthcheck and still
reports the deployment as finished), and it calls `/api/internal/crm/tick` with the container's own
secret, which proves database, migrations and env in one request.

The canonical link tells the two apart at a glance:

```bash
curl -s https://dev.servana.id/ | grep canonical   # href="https://dev.servana.id"
curl -s https://servana.id/    | grep canonical   # href="https://servana.id"
```

## When a deploy is refused

`ci.yml` refuses a **production** deploy while a pull request whose merge commit is in the tree still
carries `do-not-merge` or `review:changes-requested`. The refusal happens before `docker build`, so the
run is red with no image. Two cases look identical and are not:

- **A hold on a PR that is already merged** freezes every later deploy, however old the PR is. Find it
  with:

  ```bash
  gh pr list --state merged --limit 60 --json number,labels,mergedAt \
    --jq '.[]|select([.labels[].name]|index("do-not-merge") or index("review:changes-requested"))'
  ```

  `do-not-merge` comes off as soon as the owner says so. `review:changes-requested` comes off when the
  latest review on the merged head has no real finding; then swap it for `review:skip` with the reason
  in a comment.
- **A genuine hold on an open PR.** Fix the finding, then remove the label.

Development deploys are not gated by these labels: a review hold stops what customers see, never the
dev environment.

**Known gap.** The production gate reads the push plus a 30-commit window back from the tip of `main`
(issue #70). A release PR that carries a long development history can push a held merge out of that
window before production is deployed. The earlier signal is the `Merged while held` comment, which now
also fires when the hold is merged into `development`; treat it as a deploy stopper.

## Operating notes

- **The first deploy of a brand-new app cannot be done by the script.** It reads the build arguments
  from the running container, so bootstrap once: tag the existing image with the new tag, push it,
  `POST /api/v1/deploy` for the new app, and from then on the script builds from that container's own
  values.
- **Do not start a `docker build` while a CI `Test` or `Build` job runs.** Both need the same memory;
  the builder gets OOM-killed and looks like a broken Dockerfile. `flock /var/lock/webord-next-build`
  serialises builds, and the deploy job holds it across both steps.
- **Dev is public.** It has no VPN wall, so do not put real customer data there. Test data only.
- Roll back by reverting the PR; a revert of a `development` merge redeploys dev, a revert on `main`
  redeploys production. A migration is never reverted by editing it — write a forward migration.
