import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { SMALL_FORM_MAX_BYTES, declaredTooLarge } = await import("@/server/http/form-size");

/**
 * The "use server" directives in a source file: a statement of its own, on its own line, with the
 * line number. Unindented is the module's directive, indented one inside a function body. A comment
 * or a string that mentions it is not a directive.
 */
function serverDirectives(source: string): { line: number; kind: "module-level" | "inline" }[] {
  return source.split("\n").flatMap((text, index) => {
    const match = /^(\s*)(["'])use server\2;?\s*$/.exec(text);
    return match ? [{ line: index + 1, kind: match[1] === "" ? ("module-level" as const) : ("inline" as const) }] : [];
  });
}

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

  // Hermes review of #303: the check below walks src/app/admin only, so a server action anywhere else
  // would be open and unchecked. There is none; this keeps it so.
  it("counts a directive, at the top of a module or inside a function, and not a comment or a string about one", () => {
    const source = ['"use server";', "", "// a comment that says \"use server\";", "const note = 'use server';", "export async function f() {", "  'use server'", "}"].join("\n");
    expect(serverDirectives(source)).toEqual([
      { line: 1, kind: "module-level" },
      { line: 6, kind: "inline" },
    ]);
  });

  it("has no server action outside src/app/admin", () => {
    const outside: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) {
          if (path.relative(process.cwd(), full) !== path.join("src", "app", "admin")) walk(full);
        } else if (/\.(tsx?|jsx?|mjs)$/.test(name)) {
          for (const found of serverDirectives(readFileSync(full, "utf8"))) {
            outside.push(`${path.relative(process.cwd(), full)}:${found.line} (${found.kind})`);
          }
        }
      }
    };
    walk(path.join(process.cwd(), "src"));
    expect(outside).toEqual([]);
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
    // Every export of these modules is a server action anyone can call, whatever its shape or its
    // parameters' names: each one checks the size first, or is listed here with the reason.
    const allowed: Record<string, string> = {
      // No form to read: signing out takes no arguments, and these take only the bound token.
      "src/app/admin/actions.ts logout": "no form",
      "src/app/admin/invite/[token]/actions.ts acceptSignedIn": "no form",
      "src/app/admin/platform-invite/[token]/actions.ts acceptSignedIn": "no form",
    };
    const problems: string[] = [];
    let checked = 0;
    for (const file of actions) {
      const source = readFileSync(file, "utf8");
      const where = path.relative(process.cwd(), file);
      const exports = [...source.matchAll(/^export\s+(.*)$/gm)];
      exports.forEach((match, index) => {
        const head = match[1];
        if (/^(interface|type)\s/.test(head)) return;
        const name = /^(?:async\s+)?function\s+(\w+)|^(?:const|let|var)\s+(\w+)/.exec(head);
        if (!name) {
          problems.push(`${where}: an export this test cannot read: "export ${head}"`);
          return;
        }
        const symbol = `${where} ${name[1] ?? name[2]}`;
        checked++;
        if (symbol in allowed) return;
        // The declaration up to the next export: its body's first line must be the size check.
        const chunk = source.slice(match.index, exports[index + 1]?.index ?? source.length);
        const opening = chunk.indexOf("{\n");
        const firstLine = opening === -1 ? "" : (chunk.slice(opening + 2).split("\n").find((line) => line.trim() !== "") ?? "");
        if (!firstLine.includes("smallFormTooLarge()")) problems.push(`${symbol} does not check the size first`);
      });
    }
    // login, signup, reset, the two invites (two exports each) and the summary consent link.
    expect(checked).toBeGreaterThanOrEqual(9);
    expect(problems).toEqual([]);
  });
});
