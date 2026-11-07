#!/usr/bin/env bash
# Build-argument helpers for scripts/deploy-coolify.sh, kept apart so tests/deploy-build-args.test.ts can
# run them against a stubbed `docker`. Expects CONTAINER_FILTER to be set by the caller.

# The keys the production deploy passes to `docker build` unless BUILD_ARG_KEYS / OPTIONAL_BUILD_ARG_KEYS
# override them. Required: next.config.ts allowlists the photo host from STORAGE_*, and the Sentry DSN
# and environment are inlined into browser code. SITE_URL is required too: the canonical link, og:image
# and sitemap.xml are decided when the page is built, so a container-only value bakes localhost:3000 into
# every shared link and leaves the sitemap empty. Optional (passed only when the container has a value):
# SENTRY_AUTH_TOKEN only uploads source maps and reaches the builder stage only, never the runner
# image (Dockerfile); NEXT_PUBLIC_POSTHOG_KEY/HOST are inlined into browser code at build time
# (src/lib/telemetry/config.ts), so a value set only on the container never reaches guests' phones,
# and without a key the browser never starts PostHog (docs/TELEMETRY.md).
DEFAULT_BUILD_ARG_KEYS=STORAGE_S3_ENDPOINT,STORAGE_S3_BUCKET,STORAGE_PUBLIC_BASE_URL,NEXT_PUBLIC_SENTRY_DSN,NEXT_PUBLIC_SENTRY_ENVIRONMENT,STORAGE_S3_REGION,SITE_URL
DEFAULT_OPTIONAL_BUILD_ARG_KEYS=SENTRY_AUTH_TOKEN,NEXT_PUBLIC_POSTHOG_KEY,NEXT_PUBLIC_POSTHOG_HOST

running_container() { docker ps -q --filter "name=${CONTAINER_FILTER}-" | head -1; }

BUILD_ARGS=() # an array, so a value with a space or a glob stays one argument (the token is a secret)
resolve_build_args() { # resolve_build_args <required keys> [optional keys]; appends to BUILD_ARGS
  local keys=${1:-} optional=${2:-} container
  if [ -z "$keys" ]; then # an empty list would build an image with no DSN or photo host and still exit 0
    echo "!! no required build-argument keys given: refusing to build without them" >&2
    return 1
  fi
  container=$(running_container)
  if [ -z "$container" ]; then
    echo "!! no running container for ${CONTAINER_FILTER}: cannot read the build arguments" >&2
    echo "!! (bootstrapping a brand new app? pass them as --build-arg through BUILD_ARG_KEYS + docker build)" >&2
    return 1
  fi
  local env_dump
  env_dump=$(docker inspect "$container" --format '{{range .Config.Env}}{{println .}}{{end}}')
  local missing=""
  local key value
  IFS=',' read -r -a list <<< "$keys"
  for key in "${list[@]}"; do
    value=$(printf '%s\n' "$env_dump" | sed -n "s|^${key}=||p" | head -1)
    if [ -z "$value" ]; then missing="${missing} ${key}"; else BUILD_ARGS+=(--build-arg "${key}=${value}"); fi
  done
  if [ -n "$optional" ]; then
    IFS=',' read -r -a list <<< "$optional"
    for key in "${list[@]}"; do
      value=$(printf '%s\n' "$env_dump" | sed -n "s|^${key}=||p" | head -1)
      if [ -n "$value" ]; then BUILD_ARGS+=(--build-arg "${key}=${value}"); fi
    done
  fi
  if [ -n "$missing" ]; then
    echo "!! the running container has no value for:${missing}" >&2
    echo "!! set them on the Coolify app and redeploy before trusting an image built from here" >&2
    return 1
  fi
}

build_arg_names() { # the keys in BUILD_ARGS for this script's log, never their values (they include the Sentry token)
  printf '%s\n' "${BUILD_ARGS[@]}" | sed -n 's|^\([A-Za-z0-9_]*\)=.*|\1|p' | tr '\n' ' '
}
