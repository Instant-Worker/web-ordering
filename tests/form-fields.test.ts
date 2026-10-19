import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scanFormFields } from "../scripts/ci/form-fields";

/*
 * No duplicate form fields (docs/principles/process.md, "PR gabungan"): a duplicate id breaks a label and
 * getElementById, and a duplicate name inside one form sends two values for one field. The check runs on
 * every .tsx file under src/app and src/components, so CI fails on the PR that adds one.
 */

const files = ["src/app/**/*.tsx", "src/components/**/*.tsx"].flatMap((pattern) => globSync(pattern)).sort();

describe("form fields", () => {
  it("has no duplicate id in a component or duplicate name in a form, in src/app and src/components", () => {
    expect(files.length).toBeGreaterThan(100);
    const problems = files.flatMap((file) => scanFormFields(file, readFileSync(file, "utf8")));
    expect(problems.map((p) => `${p.file}:${p.line} ${p.kind} "${p.value}" (also on line ${p.firstLine})`)).toEqual([]);
  });

  it("reports a duplicate id and a duplicate name in a fixture", () => {
    const fixture = `
      export function Profile() {
        return (
          <form>
            <label htmlFor="phone">Nomor HP</label>
            <input id="phone" name="phone" />
            <input id="phone" name="phone" type="tel" />
          </form>
        );
      }`;
    expect(scanFormFields("Profile.tsx", fixture)).toEqual([
      { file: "Profile.tsx", line: 7, kind: "id", value: "phone", firstLine: 6 },
      { file: "Profile.tsx", line: 7, kind: "name", value: "phone", firstLine: 6 },
    ]);
  });

  it("reports a literal id repeated on every row of a list", () => {
    const fixture = `
      export function Lines({ lines }: { lines: string[] }) {
        return <ul>{lines.map((line) => <li key={line}><input id="qty" /></li>)}</ul>;
      }`;
    expect(scanFormFields("Lines.tsx", fixture)).toMatchObject([{ kind: "id", value: "qty", line: 3 }]);
  });

  it("allows what never renders twice or shares a name by design", () => {
    const fixture = `
      export function Answer({ done, editing }: { done: boolean; editing: boolean }) {
        if (done) return <h2 id="title">Selesai</h2>;
        return (
          <form>
            <h2 id="title">Jawab</h2>
            {editing ? <input id="note" name="note" /> : <input id="note" name="note" readOnly />}
            <input type="radio" name="size" value="s" />
            <input type="radio" name="size" value="l" />
            <input type="checkbox" name="tags" value="a" />
            <input type="checkbox" name="tags" value="b" />
            <button name="answer" value="accept">Setuju</button>
            <button type="submit" name="answer" value="decline">Tolak</button>
            <input id={props.id} name={field} />
            <input id={props.id} name={field} />
          </form>
        );
      }`;
    expect(scanFormFields("Answer.tsx", fixture)).toEqual([]);
  });
});
