import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// scripts/build-args.sh reads the build arguments from the running container. A stub `docker` stands in
// for it: `ps` names one container (or none), `inspect` prints the env given in CONTAINER_ENV.
const bin = mkdtempSync(path.join(tmpdir(), "build-args-"));
writeFileSync(
  path.join(bin, "docker"),
  `#!/usr/bin/env bash
case "$1" in
  ps) [ -n "$NO_CONTAINER" ] || echo c0ffee ;;
  inspect) [ "$2" = c0ffee ] && printf '%s\\n' "$CONTAINER_ENV" ;;
esac
`,
);
chmodSync(path.join(bin, "docker"), 0o755);
afterAll(() => rmSync(bin, { recursive: true, force: true }));

function resolve(required: string, optional: string, env: string[], extra: Record<string, string> = {}) {
  return resolveWith('resolve_build_args "$REQUIRED" "$OPTIONAL"', env, { REQUIRED: required, OPTIONAL: optional, ...extra });
}

function resolveWith(call: string, env: string[], extra: Record<string, string> = {}) {
  const script = `set -euo pipefail
source scripts/build-args.sh
${call}
printf '%s\\n' "\${BUILD_ARGS[@]}"
echo "names: $(build_arg_names)"`;
  const run = spawnSync("bash", ["-c", script], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CONTAINER_FILTER: "app", CONTAINER_ENV: env.join("\n"), ...extra },
    encoding: "utf8",
  });
  return { status: run.status, lines: run.stdout.trim().split("\n"), stderr: run.stderr };
}

describe("deploy build arguments", () => {
  it("passes the optional token only when the container has it, and the script's log names keys only", () => {
    const without = resolve("A,B", "SENTRY_AUTH_TOKEN", ["A=1", "B=2"]);
    expect(without.status).toBe(0);
    expect(without.lines).toEqual(["--build-arg", "A=1", "--build-arg", "B=2", "names: A B"]);

    const token = "sntrys_x y*";
    const withToken = resolve("A,B", "SENTRY_AUTH_TOKEN", ["A=1", "B=2", `SENTRY_AUTH_TOKEN=${token}`, "SENTRY_AUTH_TOKEN_OLD=z"]);
    expect(withToken.status).toBe(0);
    // A space or a glob in the value stays inside one argument.
    expect(withToken.lines).toEqual(["--build-arg", "A=1", "--build-arg", "B=2", "--build-arg", `SENTRY_AUTH_TOKEN=${token}`, "names: A B SENTRY_AUTH_TOKEN"]);
    expect(withToken.lines.at(-1)).not.toContain("sntrys");
  });

  it("fails on a missing required key, but never on a missing optional one", () => {
    const missing = resolve("A,B", "SENTRY_AUTH_TOKEN", ["A=1", "SENTRY_AUTH_TOKEN=t"]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("the running container has no value for: B");

    expect(resolve("A", "", ["A=1"]).status).toBe(0);
    // A custom lowercase key is still named in the log.
    expect(resolve("a_lower,Upper", "", ["a_lower=1", "Upper=2"]).lines.at(-1)).toBe("names: a_lower Upper");
  });

  it("refuses an empty required list instead of building with no arguments", () => {
    const empty = resolve("", "", ["A=1"]);
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain("no required build-argument keys");
  });

  it("fails when there is no running container to read from", () => {
    const none = resolve("A", "", [], { NO_CONTAINER: "1" });
    expect(none.status).toBe(1);
    expect(none.stderr).toContain("no running container for app");
  });

  it("builds the production defaults, including the browser's telemetry keys, into docker build", () => {
    // The real default lists from scripts/build-args.sh, through the same resolver the deploy runs.
    const required = ["STORAGE_S3_ENDPOINT=e", "STORAGE_S3_BUCKET=b", "STORAGE_PUBLIC_BASE_URL=u", "NEXT_PUBLIC_SENTRY_DSN=d", "NEXT_PUBLIC_SENTRY_ENVIRONMENT=production", "STORAGE_S3_REGION=r", "SITE_URL=https://servana.test"];
    const defaults = (env: string[]) =>
      resolveWith('resolve_build_args "$DEFAULT_BUILD_ARG_KEYS" "$DEFAULT_OPTIONAL_BUILD_ARG_KEYS"', env);

    const withPostHog = defaults([...required, "NEXT_PUBLIC_POSTHOG_KEY=phc_x", "NEXT_PUBLIC_POSTHOG_HOST=https://eu.i.posthog.com", "SENTRY_AUTH_TOKEN=t"]);
    expect(withPostHog.status).toBe(0);
    for (const arg of ["NEXT_PUBLIC_SENTRY_DSN=d", "NEXT_PUBLIC_POSTHOG_KEY=phc_x", "NEXT_PUBLIC_POSTHOG_HOST=https://eu.i.posthog.com", "SENTRY_AUTH_TOKEN=t", "SITE_URL=https://servana.test"]) {
      expect(withPostHog.lines).toContain(arg);
    }

    // PostHog stays optional: an app without a key still deploys, and no empty build arg is passed.
    const without = defaults(required);
    expect(without.status).toBe(0);
    expect(without.lines.join(" ")).not.toContain("POSTHOG");
    // The Sentry DSN is required.
    expect(defaults(required.filter((e) => !e.startsWith("NEXT_PUBLIC_SENTRY_DSN="))).status).toBe(1);

    // The deploy itself falls back to these same lists, so the run above is the one production gets.
    const deploy = readFileSync("scripts/deploy-coolify.sh", "utf8");
    expect(deploy).toContain('source "$REPO_DIR/scripts/build-args.sh"');
    expect(deploy).toContain("BUILD_ARG_KEYS=${BUILD_ARG_KEYS:-$DEFAULT_BUILD_ARG_KEYS}");
    expect(deploy).toContain("OPTIONAL_BUILD_ARG_KEYS=${OPTIONAL_BUILD_ARG_KEYS:-$DEFAULT_OPTIONAL_BUILD_ARG_KEYS}");
    expect(deploy).toContain('resolve_build_args "$BUILD_ARG_KEYS" "$OPTIONAL_BUILD_ARG_KEYS"');
  });
});
