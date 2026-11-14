#!/usr/bin/env bash
# Build the Servana image on this box, push it to the local registry, deploy it through Coolify and
# prove the NEW container is the one serving before the job is allowed to pass.
#
# Why the image is built here instead of by Coolify: the repository is private and the organisation
# has deploy keys disabled, so Coolify has no credentials to clone it. The `servana` app is a
# `dockerimage` app that pulls `127.0.0.1:5000/web-ordering:latest` from the registry on this box, so
# building + pushing here is the only deploy path that needs no extra GitHub permission.
# Before this script existed, a merge to `main` went green and deployed nothing: the running
# container only moved when someone rebuilt by hand, which is how a Counter fix sat unreleased.
#
# Usage:
#   COOLIFY_TOKEN=... APP_UUID=<app uuid> IMAGE=127.0.0.1:5000/<name>:latest DOMAIN=<public host> \
#     bash scripts/deploy-coolify.sh
#
# Optional: COOLIFY_URL (default http://localhost:8000), COOLIFY_APP_CONTAINER (container name filter,
# default the app uuid), BUILD_ARG_KEYS (comma separated env keys passed to the build),
# OPTIONAL_BUILD_ARG_KEYS (the same, but passed only when the running container has a value),
# HEALTH_PATH (default /), SKIP_BUILD=1 to deploy the image already in the registry.
#
# The build arguments are read from the RUNNING container, not from a hardcoded list: `next.config.ts`
# reads STORAGE_* at build time to allowlist the photo host, so an image built without them serves
# guest photos from nowhere. Missing build configuration FAILS the deploy instead of silently
# shipping an image with an empty allowlist.
set -euo pipefail

: "${COOLIFY_TOKEN:?set COOLIFY_TOKEN (Coolify API token with the read and deploy abilities)}"
: "${APP_UUID:?set APP_UUID to the Coolify application uuid}"
: "${IMAGE:?set IMAGE to 127.0.0.1:5000/<name>:<tag>}"
: "${DOMAIN:?set DOMAIN to the public host this app serves, e.g. servana.example.com}"

COOLIFY_URL=${COOLIFY_URL:-http://localhost:8000}
API="${COOLIFY_URL%/}/api/v1"
CONTAINER_FILTER=${COOLIFY_APP_CONTAINER:-$APP_UUID}
HEALTH_PATH=${HEALTH_PATH:-/}
REPO_DIR=${REPO_DIR:-$(git rev-parse --show-toplevel)}
cd "$REPO_DIR"

api() { # api <method> <path> [body]
  local method=$1 path=$2 body=${3:-}
  if [ -n "$body" ]; then
    curl -fsS -X "$method" -H "Authorization: Bearer ${COOLIFY_TOKEN}" -H "Content-Type: application/json" -d "$body" "${API}${path}"
  else
    curl -fsS -X "$method" -H "Authorization: Bearer ${COOLIFY_TOKEN}" "${API}${path}"
  fi
}

echo "== commit: $(git log -1 --format='%h %s')"

# ---------------------------------------------------------------- cancelled-run guard
# GitHub stops the job when a run is cancelled, but a `docker build` already running here keeps
# going and would push the same tag and restart the app — two builds racing on one tag is how dev
# served two versions at once (2026-11-14). The RUN stays `in_progress` while that process lives, so
# the job's own status is what tells the truth: it flips to `completed` the moment the cancel lands.
# A manual run has no GITHUB_RUN_ID and skips this.
assert_run_active() {
  local label=$1
  [ -n "${GITHUB_RUN_ID:-}" ] || return 0
  local state
  state=$(curl -fsS --max-time 10 \
    -H "Authorization: Bearer ${GITHUB_TOKEN:?GITHUB_TOKEN is required in CI}" \
    -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/jobs?per_page=100" \
    | python3 -c 'import json,os,sys
want = os.environ.get("GITHUB_JOB", "").lower()
for job in json.load(sys.stdin)["jobs"]:
    if job["name"].lower() == want:
        print(job["status"])
        break
else:
    print("unknown")') || {
      echo "!! cannot read the jobs of run ${GITHUB_RUN_ID} before ${label}; refusing to continue" >&2
      exit 1
    }
  case "$state" in
    in_progress|queued) echo "== job ${GITHUB_JOB} is ${state}, continuing ${label}" ;;
    *) echo "!! job ${GITHUB_JOB} is ${state}; refusing to ${label}" >&2; exit 1 ;;
  esac
}

# One deploy per target at a time, held from before the build until the health probe passes. GitHub's
# `concurrency` does not protect a run that was already cancelled: its job keeps building and would
# push the same tag while the next run does too. A lock is released when the process dies, so a
# cancelled run cannot overlap the next one.
LOCK="/var/lock/servana-deploy-${APP_UUID}.lock"
if [ "${DEPLOY_LOCKED:-0}" != "1" ]; then
  export DEPLOY_LOCKED=1
  exec flock -w 1800 "$LOCK" bash "$0" "$@"
fi

# ---------------------------------------------------------------- build arguments
# shellcheck source=scripts/build-args.sh
source "$REPO_DIR/scripts/build-args.sh"
# Defaults (and why each key is there) live in build-args.sh, where tests/deploy-build-args.test.ts
# runs them through the resolver.
BUILD_ARG_KEYS=${BUILD_ARG_KEYS:-$DEFAULT_BUILD_ARG_KEYS}
OPTIONAL_BUILD_ARG_KEYS=${OPTIONAL_BUILD_ARG_KEYS:-$DEFAULT_OPTIONAL_BUILD_ARG_KEYS}

if [ "${SKIP_BUILD:-0}" != "1" ]; then
  resolve_build_args "$BUILD_ARG_KEYS" "$OPTIONAL_BUILD_ARG_KEYS"
  # The Sentry release is the commit. The build plugin names the uploaded release with it and bakes it
  # into the app, so events and source maps agree (.git is not in the build context to read it from).
  BUILD_ARGS+=(--build-arg "SENTRY_RELEASE=$(git rev-parse HEAD)" --build-arg "APP_COMMIT=$(git rev-parse HEAD)")
  echo "== build args: $(build_arg_names)"
  docker build "${BUILD_ARGS[@]}" -t "$IMAGE" .
  assert_run_active "push ${IMAGE}"
  docker push "$IMAGE"
fi
BUILT_ID=$(docker image inspect "$IMAGE" --format '{{.Id}}')
echo "== image ${IMAGE} ${BUILT_ID:0:19}"

# A dockerimage app pulls the name+tag stored ON THE APP, not the tag just pushed, so a pinned tag
# deploys the previous image while this script reports success. That pin served a stale build for 45
# minutes on 2026-11-07 and crash-looped on a migration the database had already applied, so a
# mismatch stops the deploy here instead of at the healthcheck.
APP_IMAGE=$(api GET "/applications/${APP_UUID}" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("%s:%s" % (d["docker_registry_image_name"], d["docker_registry_image_tag"]))')
if [ "$APP_IMAGE" != "$IMAGE" ]; then
  echo "!! the app pulls ${APP_IMAGE} but this build pushes ${IMAGE}" >&2
  echo "!! set the app's image tag to '${IMAGE##*:}' (Coolify UI, or PATCH /applications/${APP_UUID}) and deploy again" >&2
  exit 1
fi
echo "== the app pulls ${APP_IMAGE}"

# ---------------------------------------------------------------- deploy
assert_run_active "deploy ${APP_UUID}"
DEPLOYMENT=$(api POST "/deploy" "{\"uuid\":\"${APP_UUID}\"}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["deployments"][0]["deployment_uuid"])')
echo "== deployment ${DEPLOYMENT}"
# A token scoped to read+deploy is not shown the deployment LOG (Coolify hides `logs` from any token
# without read:sensitive, which is a much wider grant than a deploy needs), so the status is what
# this poll reads; the diagnostic below covers a failure from the box itself.
DEPLOY_STATUS=$(python3 - "$API" "$COOLIFY_TOKEN" "$DEPLOYMENT" <<'PY'
import json, sys, time, urllib.request
api, token, deployment = sys.argv[1], sys.argv[2], sys.argv[3]
def get(path):
    req = urllib.request.Request(api + path, headers={"Authorization": "Bearer " + token})
    return json.load(urllib.request.urlopen(req, timeout=60))
for _ in range(120):
    d = get(f"/deployments/{deployment}")
    if d["status"] not in ("queued", "in_progress", "running"):
        for entry in (json.loads(d["logs"])[-8:] if d.get("logs") else []):
            print("   ", (entry.get("output") or "").strip()[:200], file=sys.stderr)
        print(d["status"])
        sys.exit(0)
    time.sleep(10)
print("timed_out")
PY
)
echo "== deployment status: ${DEPLOY_STATUS}"

# Diagnostics on a failed deployment: Coolify rolls back to the PREVIOUS container and the reason is
# only in the new container's own health log (a failed probe, a port mismatch, a crash on start).
if [ "$DEPLOY_STATUS" != "finished" ]; then
  echo "!! the deployment did not finish" >&2
  for c in $(docker ps -a --format '{{.ID}}' --filter "name=${CONTAINER_FILTER}-" | head -3); do
    echo "!! container ${c:0:12}: $(docker inspect "$c" --format '{{.State.Status}} {{.State.Health.Status}}')" >&2
    docker inspect "$c" --format '{{range .State.Health.Log}}   probe: {{.ExitCode}} {{.Output}}{{println}}{{end}}' 2>/dev/null >&2 || true
    docker logs --tail 20 "$c" >&2 2>&1 || true
  done
  exit 1
fi

# ---------------------------------------------------------------- verify the NEW container
# A finished deployment is not a healthy app: Coolify rolls a failed healthcheck back to the previous
# container and still reports the deployment as finished, so check the running artifact itself.
# During the rolling update BOTH containers exist for a moment, so wait for a running container that
# carries the image just built instead of taking whichever one `docker ps` lists first — otherwise a
# healthy new container is reported as "not the image just built" because the old one answered.
container=""
for _ in $(seq 1 30); do
  for c in $(docker ps -q --filter "name=${CONTAINER_FILTER}-"); do
    if [ "$(docker inspect "$c" --format '{{.Image}}')" = "$BUILT_ID" ]; then
      container=$c
      break
    fi
  done
  [ -n "$container" ] || { sleep 2; continue; }
  state=$(docker inspect "$container" --format '{{.State.Status}} {{.State.Health.Status}}')
  [ "$state" = "running healthy" ] && break
  sleep 2
done
[ -n "$container" ] || {
  echo "!! no running container for ${CONTAINER_FILTER} carries the image just built (${BUILT_ID:0:19})" >&2
  docker ps -a --format '   {{.ID}} {{.Names}} {{.Status}} {{.Image}}' --filter "name=${CONTAINER_FILTER}-" >&2
  exit 1
}

LIVE_ID=$(docker inspect "$container" --format '{{.Image}}')
LIVE_STATUS=$(docker inspect "$container" --format '{{.State.Status}}/{{.State.Health.Status}}')
echo "== container ${container:0:12} ${LIVE_STATUS} image=${LIVE_ID:0:19}"
case "$LIVE_STATUS" in
  running/healthy) : ;;
  *) echo "!! container state is ${LIVE_STATUS}, expected running/healthy" >&2; exit 1 ;;
esac
# The previous container must be gone once the rolling update completes; a leftover one is how the
# app ends up serving an old build on one of its two addresses.
sleep 5
stale=$(docker ps -q --filter "name=${CONTAINER_FILTER}-" | grep -v "^${container}$" || true)
[ -z "$stale" ] || echo "::warning::another container is still running for ${CONTAINER_FILTER}: ${stale:0:12}"

# ---------------------------------------------------------------- verify the app answers
probe() { # probe <path> -> prints the status code, resolving the host to this box
  curl -sS -o /dev/null -w '%{http_code}' --max-time 20 \
    --resolve "${DOMAIN}:443:127.0.0.1" "https://${DOMAIN}${1}" || echo "000"
}
fail=0
for path in "$HEALTH_PATH" /counter; do
  code=$(probe "$path")
  echo "== GET ${path} -> ${code}"
  case "$code" in 2*) : ;; *) echo "!! ${path} answered ${code}" >&2; fail=1 ;; esac
done
admin_code=$(probe /admin)
echo "== GET /admin -> ${admin_code} (sign-in redirect expected)"
case "$admin_code" in 2*|3*) : ;; *) echo "!! /admin answered ${admin_code}" >&2; fail=1 ;; esac

# The CRM tick goes through the database, the migrations and the injected env in one call: it is the
# cheapest proof that this container is configured, not just listening.
cron_secret=$(docker inspect "$container" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's|^CRM_CRON_SECRET=||p' | head -1)
if [ -n "$cron_secret" ]; then
  tick=$(curl -sS -o /tmp/crm-tick.json -w '%{http_code}' --max-time 60 -X POST \
    -H "authorization: Bearer ${cron_secret}" --resolve "${DOMAIN}:443:127.0.0.1" \
    "https://${DOMAIN}/api/internal/crm/tick" || echo "000")
  echo "== POST /api/internal/crm/tick -> ${tick}"
  if [ "$tick" != "200" ]; then echo "!! the app could not run its CRM tick: $(head -c 200 /tmp/crm-tick.json)" >&2; fail=1; fi
else
  echo "!! CRM_CRON_SECRET is not set on the container, skipping the database probe" >&2
fi

[ "$fail" = "0" ] || { echo "!! deploy finished but the app did not verify" >&2; exit 1; }
echo "== deploy verified: ${IMAGE} is serving https://${DOMAIN}"
