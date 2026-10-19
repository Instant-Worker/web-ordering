import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { SMALL_FORM_MAX_BYTES, declaredTooLarge } = await import("@/server/http/form-size");

/**
 * The parser's syntax errors for a parsed file. parseDiagnostics is not in the public typings, but
 * it is where the parser keeps them; if a TypeScript upgrade drops or renames it, this says so
 * instead of every file reading as unparsable (Hermes review 5564224018 on #314).
 */
function parseErrors(file: ts.SourceFile): readonly ts.Diagnostic[] {
  const errors: unknown = (file as unknown as { parseDiagnostics?: unknown }).parseDiagnostics;
  if (!Array.isArray(errors)) {
    throw new Error(`TypeScript ${ts.version} no longer keeps a source file's syntax errors in parseDiagnostics: update parseErrors in tests/form-size.test.ts`);
  }
  return errors as readonly ts.Diagnostic[];
}

/**
 * The "use server" directives in a source file, with their line numbers, read by the TypeScript
 * parser: the directive prologue of the module (module-level) and of every function body (inline).
 * A comment, a string, a template literal or a regular expression holding the words is not a
 * directive. A file the parser cannot read cleanly fails the test instead of being skipped.
 */
function serverDirectives(source: string, fileName = "source.tsx"): { line: number; kind: "module-level" | "inline" }[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const errors = parseErrors(file);
  if (errors.length > 0) {
    throw new Error(`${fileName}: cannot be read: ${ts.flattenDiagnosticMessageText(errors[0].messageText, " ")}`);
  }
  const found: { line: number; kind: "module-level" | "inline" }[] = [];
  const prologue = (statements: ts.NodeArray<ts.Statement>, kind: "module-level" | "inline") => {
    for (const statement of statements) {
      if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
      if (statement.expression.text === "use server") {
        found.push({ line: file.getLineAndCharacterOfPosition(statement.getStart(file)).line + 1, kind });
      }
    }
  };
  prologue(file.statements, "module-level");
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node) && "body" in node && node.body && ts.isBlock(node.body)) prologue(node.body.statements, "inline");
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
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

  // Hermes review of #314: a regular expression holding a slash and a star is not a comment, so the
  // directive after it still counts; and a file the parser cannot read fails instead of passing.
  // Hermes review 5564224018 on #314: the syntax errors come from an internal field, so check it is
  // there, and that a missing one fails with its own message, not as "cannot be read".
  it("reads the parser's syntax errors, and says so if TypeScript stops keeping them there", () => {
    expect(parseErrors(ts.createSourceFile("ok.ts", "export const x = 1;", ts.ScriptTarget.Latest, true))).toEqual([]);
    expect(parseErrors(ts.createSourceFile("bad.ts", "const doc = `never closed", ts.ScriptTarget.Latest, true)).length).toBeGreaterThan(0);
    // A fake file, so the test does not depend on whether the real property can be deleted (review of #321).
    const without = { parseDiagnostics: undefined } as unknown as ts.SourceFile;
    expect(() => parseErrors(without)).toThrow(/no longer keeps a source file's syntax errors in parseDiagnostics/);
  });

  it("counts a directive after a regular expression, and refuses a file it cannot read", () => {
    const regexStar = [
      "const isSlashOrStar = /[/*]/;",
      "",
      "export async function openActionAfterRegex() {",
      '  "use server";',
      '  return isSlashOrStar.test("x");',
      "}",
    ].join("\n");
    expect(serverDirectives(regexStar, "regex_star.ts")).toEqual([{ line: 4, kind: "inline" }]);
    expect(serverDirectives('const close = /\\*\\//;\nexport const f = async () => {\n  "use server";\n};', "arrow.ts")).toEqual([{ line: 3, kind: "inline" }]);
    expect(() => serverDirectives(["/* never closed", '"use server";'].join("\n"), "open_block.ts")).toThrow(/open_block\.ts: cannot be read/);
    expect(() => serverDirectives(["const doc = `never closed", '"use server";'].join("\n"), "open_template.ts")).toThrow(/cannot be read/);
  });

  it("has no server action outside src/app/admin", () => {
    const outside: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) {
          if (path.relative(process.cwd(), full) !== path.join("src", "app", "admin")) walk(full);
        } else if (/\.(tsx?|jsx?|mjs)$/.test(name)) {
          for (const found of serverDirectives(readFileSync(full, "utf8"), full)) {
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
    const actions = files.filter((file) => serverDirectives(readFileSync(file, "utf8"), file).some((found) => found.kind === "module-level"));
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
