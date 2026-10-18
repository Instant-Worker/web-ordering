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
  const script = `set -euo pipefail
source scripts/build-args.sh
resolve_build_args "$REQUIRED" "$OPTIONAL"
printf '%s\\n' "\${BUILD_ARGS[@]}"
echo "names: $(build_arg_names)"`;
  const run = spawnSync("bash", ["-c", script], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CONTAINER_FILTER: "app", REQUIRED: required, OPTIONAL: optional, CONTAINER_ENV: env.join("\n"), ...extra },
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

  it("fails when there is no running container to read from", () => {
    const none = resolve("A", "", [], { NO_CONTAINER: "1" });
    expect(none.status).toBe(1);
    expect(none.stderr).toContain("no running container for app");
  });

  it("builds the browser's telemetry keys into the image (they are inlined at build time)", () => {
    const script = readFileSync("scripts/deploy-coolify.sh", "utf8");
    const keys = (name: string) => (script.match(new RegExp(`^${name}=\\$\\{${name}:-([^}]*)\\}`, "m"))?.[1] ?? "").split(",");
    expect(keys("BUILD_ARG_KEYS")).toEqual(expect.arrayContaining(["NEXT_PUBLIC_SENTRY_DSN", "NEXT_PUBLIC_SENTRY_ENVIRONMENT"]));
    // PostHog stays optional: without a key the browser SDK never starts (docs/TELEMETRY.md).
    expect(keys("OPTIONAL_BUILD_ARG_KEYS")).toEqual(expect.arrayContaining(["SENTRY_AUTH_TOKEN", "NEXT_PUBLIC_POSTHOG_KEY", "NEXT_PUBLIC_POSTHOG_HOST"]));
  });
});
