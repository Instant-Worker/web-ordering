import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { SMALL_FORM_MAX_BYTES, declaredTooLarge } = await import("@/server/http/form-size");

// #263 (Hermes review 5562668693): the server action body limit is app-wide (32 MB, for photos), so
// actions anyone can reach without a Studio session refuse a large form themselves.
describe("forms without files, reachable without a Studio session", () => {
  it("refuses a declared body over 1 MB, and leaves a missing header to the framework's limit", () => {
    expect(declaredTooLarge(null)).toBe(false);
    expect(declaredTooLarge("")).toBe(false);
    expect(declaredTooLarge("2048")).toBe(false);
    expect(declaredTooLarge(String(SMALL_FORM_MAX_BYTES))).toBe(false);
    expect(declaredTooLarge(String(SMALL_FORM_MAX_BYTES + 1))).toBe(true);
    expect(declaredTooLarge(String(24 * 1024 * 1024))).toBe(true);
    expect(declaredTooLarge("abc")).toBe(true);
    expect(declaredTooLarge("-1")).toBe(true);
  });

  it("checks it first in every server action outside the signed-in Studio pages", () => {
    const root = path.join(process.cwd(), "src/app/admin");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) {
          if (name !== "(app)") walk(full);
        } else if (/\.tsx?$/.test(name)) files.push(full);
      }
    };
    walk(root);
    const actions = files.filter((file) => readFileSync(file, "utf8").startsWith('"use server"'));
    expect(actions.length).toBeGreaterThanOrEqual(5);
    const unguarded: string[] = [];
    let checked = 0;
    for (const file of actions) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/export async function (\w+)\([^)]*formData: FormData[^)]*\)[^{]*\{\n(.*)\n/g)) {
        checked++;
        if (!match[2].includes("smallFormTooLarge()")) unguarded.push(`${path.relative(process.cwd(), file)} ${match[1]}`);
      }
    }
    // login, signup, reset, the two invites and the summary consent link.
    expect(checked).toBeGreaterThanOrEqual(6);
    expect(unguarded).toEqual([]);
  });
});
