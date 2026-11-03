import { describe, expect, it } from "vitest";
import { scanFormFields, hasAllowReason } from "../scripts/ci/form-fields";

describe("Issue #532: form-fields scanner fixes — TEST CASES (fail until fix applied)", () => {
  // =============================================
  // ISSUE 1: `multiple` yang bukan literal ikut membebaskan pemeriksaan nama
  // =============================================
  it("Issue 1: reports duplicate name for select with non-literal multiple={prop}", () => {
    const fixture = `
      export function Test1({ multi }: { multi: boolean }) {
        return (
          <form>
            <select name="size" multiple={multi}><option>s</option></select>
            <select name="size"><option>l</option></select>
          </form>
        );
      }`;
    // EXPECTED AFTER FIX: duplicate "size" name reported
    // CURRENTLY: returns [] (bug)
    const result = scanFormFields("Test1.tsx", fixture);
    expect(result).toMatchObject([{ kind: "name", value: "size", line: 6 }]);
  });

  it("Issue 1: allows literal <select multiple> without duplicate name", () => {
    const fixture = `
      export function Test1() {
        return (
          <form>
            <select name="tags" multiple><option>a</option></select>
            <select name="tags" multiple><option>b</option></select>
          </form>
        );
      }`;
    // This should continue to work (no duplicate)
    expect(scanFormFields("Test1.tsx", fixture)).toEqual([]);
  });

  it("Issue 1: reports duplicate name for <input multiple> (not a select)", () => {
    const fixture = `
      export function Test1() {
        return (
          <form>
            <input name="x" multiple />
            <input name="x" />
          </form>
        );
      }`;
    // EXPECTED AFTER FIX: duplicate "x" name reported (input multiple doesn't group)
    // CURRENTLY: returns [] (bug)
    const result = scanFormFields("Test1.tsx", fixture);
    expect(result).toMatchObject([{ kind: "name", value: "x", line: 6 }]);
  });

  // =============================================
  // ISSUE 2: Field terlihat di dua map berbeda tidak dibandingkan
  // =============================================
  it("Issue 2: reports duplicate name for visible fields in two different .map() callbacks", () => {
    const fixture = `
      export function Test2({ a, b }: { a: string[]; b: string[] }) {
        return (
          <form>
            {a.map((v) => <input key={v} name="qty" />)}
            {b.map((v) => <input key={v} name="qty" />)}
          </form>
        );
      }`;
    // EXPECTED AFTER FIX: duplicate "qty" name reported (visible fields in different maps)
    // CURRENTLY: returns [] (bug - cross-map exception applies to all fields)
    const result = scanFormFields("Test2.tsx", fixture);
    expect(result).toMatchObject([{ kind: "name", value: "qty", line: 6, firstLine: 5 }]);
  });

  it("Issue 2: allows hidden fields in two different .map() callbacks", () => {
    const fixture = `
      export function Test2({ a, b }: { a: string[]; b: string[] }) {
        return (
          <form>
            {a.map((v) => <input key={v} type="hidden" name="ids" value={v} />)}
            {b.map((v) => <input key={v} type="hidden" name="ids" value={v} />)}
          </form>
        );
      }`;
    // This should continue to work (hidden fields are per-row by design)
    expect(scanFormFields("Test2.tsx", fixture)).toEqual([]);
  });

  it("Issue 2: allows radio/checkbox fields in two different .map() callbacks", () => {
    const fixture = `
      export function Test2({ a, b }: { a: string[]; b: string[] }) {
        return (
          <form>
            {a.map((v) => <input key={v} type="radio" name="choice" value={v} />)}
            {b.map((v) => <input key={v} type="checkbox" name="choice" value={v} />)}
          </form>
        );
      }`;
    // Grouped types (radio/checkbox) share name by design even across maps
    expect(scanFormFields("Test2.tsx", fixture)).toEqual([]);
  });

  // =============================================
  // ISSUE 3: Penanda allow masih terbaca di teks yang terlihat
  // =============================================
  it("Issue 3: hasAllowReason returns false for marker inside visible text (JSX element)", () => {
    // EXPECTED AFTER FIX: false (marker in visible text shouldn't count)
    // CURRENTLY: true (bug - regex matches inside JSX text content)
    expect(hasAllowReason('<p>// form-fields-allow alasan</p>')).toBe(false);
    expect(hasAllowReason('<div>/* form-fields-allow alasan */</div>')).toBe(false);
    expect(hasAllowReason('<span>{`// form-fields-allow alasan`}</span>')).toBe(false);
  });

  it("Issue 3: hasAllowReason returns true for legitimate markers", () => {
    // These should continue to work
    expect(hasAllowReason('// form-fields-allow alasan')).toBe(true);
    expect(hasAllowReason('{/* form-fields-allow alasan */}')).toBe(true);
    expect(hasAllowReason('<input name="q" /> {/* form-fields-allow alasan */}')).toBe(true);
    expect(hasAllowReason('  // form-fields-allow alasan')).toBe(true);
  });

  it("Issue 3: scanner ignores allow marker in visible text and reports duplicate", () => {
    const fixture = `
      export function Test3() {
        return (
          <form>
            <p>// form-fields-allow alasan</p>
            <input id="q" name="q" />
            <input id="q" name="q" />
          </form>
        );
      }`;
    // EXPECTED AFTER FIX: duplicate reported (allow marker in visible text ignored)
    // CURRENTLY: returns [] (bug - marker in <p> text incorrectly allows)
    const result = scanFormFields("Test3.tsx", fixture);
    expect(result).toMatchObject([
      { kind: "id", value: "q", line: 7 },
      { kind: "name", value: "q", line: 7 },
    ]);
  });

  it("Issue 3: scanner honours allow marker in JSX comment", () => {
    const fixture = `
      export function Test6() {
        return (
          <form>
            <span>{/* form-fields-allow alasan */}</span>
            <input id="q" name="q" />
            <input id="q" name="q" />
          </form>
        );
      }`;
    // EXPECTED AFTER FIX: [] (JSX comment with allow marker should allow)
    // CURRENTLY: reports duplicate (bug - JSX comment not recognized)
    expect(scanFormFields("Test6.tsx", fixture)).toEqual([]);
  });

  it("Issue 3: scanner honours allow marker in line comment", () => {
    const fixture = `
      export function Test6() {
        return (
          <form>
            {/* form-fields-allow alasan */}
            <input id="q" name="q" />
            <input id="q" name="q" />
          </form>
        );
      }`;
    // EXPECTED AFTER FIX: [] (line comment with allow marker should allow)
    // CURRENTLY: reports duplicate (bug)
    expect(scanFormFields("Test6.tsx", fixture)).toEqual([]);
  });
});
