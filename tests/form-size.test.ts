import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { SMALL_FORM_MAX_BYTES, declaredTooLarge } = await import("@/server/http/form-size");

/**
 * The source with the bodies of block comments and template literals blanked out (newlines kept, so
 * line numbers stay): a "use server" written inside one is text, not a directive.
 */
function blankCommentsAndTemplates(source: string): string {
  let out = "";
  let state: "code" | "line" | "block" | "single" | "double" | "template" = "code";
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    const next = source[i + 1];
    const blank = char === "\n" ? "\n" : " ";
    switch (state) {
      case "code":
        if (char === "/" && next === "/") state = "line";
        else if (char === "/" && next === "*") {
          state = "block";
          out += "  ";
          i++;
          continue;
        } else if (char === "'") state = "single";
        else if (char === '"') state = "double";
        else if (char === "`") {
          state = "template";
          out += " ";
          continue;
        }
        out += char;
        break;
      case "line":
        if (char === "\n") state = "code";
        out += char;
        break;
      case "block":
        if (char === "*" && next === "/") {
          state = "code";
          out += "  ";
          i++;
        } else out += blank;
        break;
      case "single":
      case "double":
        if (char === "\\") {
          out += char + (next ?? "");
          i++;
          break;
        }
        if ((state === "single" && char === "'") || (state === "double" && char === '"') || char === "\n") state = "code";
        out += char;
        break;
      case "template":
        if (char === "\\") {
          out += blank + (next === "\n" ? "\n" : " ");
          i++;
        } else if (char === "`") {
          state = "code";
          out += " ";
        } else out += blank;
        break;
    }
  }
  return out;
}

/**
 * The "use server" directives in a source file: a statement of its own on its line, optionally
 * followed by a line or block comment, with the line number. Module-level when nothing but comments
 * and blank lines come before it, inline otherwise (a directive inside a function body). Text in a
 * comment, a string or a template literal is not a directive.
 */
function serverDirectives(source: string): { line: number; kind: "module-level" | "inline" }[] {
  let codeSeen = false;
  return blankCommentsAndTemplates(source)
    .split("\n")
    .flatMap((text, index) => {
      const match = /^\s*(["'])use server\1;?\s*(?:\/\/.*|\/\*.*\*\/\s*)?$/.exec(text);
      const code = text.replace(/\/\/.*$/, "").trim() !== "";
      const found = match ? [{ line: index + 1, kind: codeSeen ? ("inline" as const) : ("module-level" as const) }] : [];
      if (code) codeSeen = true;
      return found;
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

  // Hermes review of #310: a trailing comment does not hide a directive, and a block comment or a
  // template literal holding the words is not one.
  it("counts a directive with a trailing comment, and not one inside a block comment or a template literal", () => {
    expect(serverDirectives('"use server"; // open to everyone')).toEqual([{ line: 1, kind: "module-level" }]);
    expect(serverDirectives("'use server' /* reason */")).toEqual([{ line: 1, kind: "module-level" }]);
    expect(serverDirectives(["/*", '"use server";', "*/", "export const x = 1;"].join("\n"))).toEqual([]);
    expect(serverDirectives(["const doc = `", '"use server";', "`;"].join("\n"))).toEqual([]);
    // Kind is by position, not indentation: an unindented directive inside a function is inline.
    expect(serverDirectives(["// header", "export async function f() {", '"use server";', "}"].join("\n"))).toEqual([{ line: 3, kind: "inline" }]);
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
    // The same reading of a directive as the test above: a module whose own directive marks it as server actions.
    const actions = files.filter((file) => serverDirectives(readFileSync(file, "utf8")).some((found) => found.kind === "module-level"));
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
