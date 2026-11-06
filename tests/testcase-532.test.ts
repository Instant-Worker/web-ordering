import { scanFormFields } from "../scripts/ci/form-fields";
import { describe, expect, it } from "vitest";

describe("Issue #532 - form-fields scanner fixes", () => {
  // Issue 1: `multiple` yang bukan literal ({true} atau bare) HARUS dilaporkan
  it("reports duplicate name on select with multiple={variable}", () => {
    const fixture = `
      export function Test() {
        const multi = false;
        return (
          <form>
            <select name="size" multiple={multi}><option>s</option></select>
            <select name="size"><option>l</option></select>
          </form>
        );
      }
    `;
    expect(scanFormFields("test.tsx", fixture)).toMatchObject([
      { kind: "name", value: "size", line: 7 },
    ]);
  });

  // Issue 1: bare `multiple` atau `multiple={true}` di <select> diizinkan
  it("allows bare multiple on select", () => {
    const fixture = `
      export function Test() {
        return (
          <form>
            <select name="size" multiple><option>s</option></select>
            <select name="size"><option>l</option></select>
          </form>
        );
      }
    `;
    expect(scanFormFields("test.tsx", fixture)).toEqual([]);
  });

  it("allows multiple={true} on select", () => {
    const fixture = `
      export function Test() {
        return (
          <form>
            <select name="size" multiple={true}><option>s</option></select>
            <select name="size"><option>l</option></select>
          </form>
        );
      }
    `;
    expect(scanFormFields("test.tsx", fixture)).toEqual([]);
  });

  // Issue 1: <input multiple> TIDAK diizinkan (bukan grouped)
  it("reports duplicate name on input with multiple={true}", () => {
    const fixture = `
      export function Test() {
        return (
          <form>
            <input name="x" multiple={true} />
            <input name="x" />
          </form>
        );
      }
    `;
    expect(scanFormFields("test.tsx", fixture)).toMatchObject([
      { kind: "name", value: "x", line: 6 },
    ]);
  });

  // Issue 2: Field terlihat di dua map berbeda HARUS dilaporkan
  it("reports duplicate name on visible fields in two different maps", () => {
    const fixture = `
      export function Test({ a, b }: { a: string[]; b: string[] }) {
        return (
          <form>
            {a.map((v) => <input key={v} name="qty" />)}
            {b.map((v) => <input key={v} name="qty" />)}
          </form>
        );
      }
    `;
    expect(scanFormFields("test.tsx", fixture)).toMatchObject([
      { kind: "name", value: "qty", line: 6 },
    ]);
  });

  // Issue 2: Hidden fields di dua map berbeda diizinkan (per #516)
  it("allows hidden fields in two different maps", () => {
    const fixture = `
      export function Test({ a, b }: { a: string[]; b: string[] }) {
        return (
          <form>
            {a.map((v) => <input key={v} type="hidden" name="ids" value={v} />)}
            {b.map((v) => <input key={v} type="hidden" name="ids" value={v} />)}
          </form>
        );
      }
    `;
    expect(scanFormFields("test.tsx", fixture)).toEqual([]);
  });

  // Issue 2: Radio/checkbox di dua map berbeda diizinkan (grouped types)
  it("allows radio fields in two different maps", () => {
    const fixture = `
      export function Test({ a, b }: { a: string[]; b: string[] }) {
        return (
          <form>
            {a.map((v) => <input key={v} type="radio" name="choice" value={v} />)}
            {b.map((v) => <input key={v} type="radio" name="choice" value={v} />)}
          </form>
        );
      }
    `;
    expect(scanFormFields("test.tsx", fixture)).toEqual([]);
  });

  // Issue 3: Penanda allow di teks terlihat (bukan komentar) TIDAK berlaku
  it("does not allow form-fields-allow marker in visible text", () => {
    const fixture = `
      export function Test() {
        return (
          <form>
            <input name="q" />
            <p>// form-fields-allow alasan</p>
            <input name="q" />
          </form>
        );
      }
    `;
    expect(scanFormFields("test.tsx", fixture)).toMatchObject([
      { kind: "name", value: "q", line: 7 },
    ]);
  });

  // Issue 3: Penanda allow di dalam komentar JSX tetap berlaku
  it("allows form-fields-allow marker in JSX comment", () => {
    const fixture = `
      export function Test() {
        return (
          <form>
            <input name="q" />
            {/* form-fields-allow alasan */}
            <input name="q" />
          </form>
        );
      }
    `;
    expect(scanFormFields("test.tsx", fixture)).toEqual([]);
  });

  // Issue 3: penanda allow di baris tepat di atas temuan tetap berlaku (aturan scripts/ci/form-fields.ts: baris yang sama atau baris sebelumnya)
  it("allows form-fields-allow marker on the line right above the duplicate", () => {
    const fixture = `
      export function Test() {
        return (
          <form>
            <input name="q" />
            {/* form-fields-allow alasan */}
            <input name="q" />
          </form>
        );
      }
    `;
    expect(scanFormFields("test.tsx", fixture)).toEqual([]);
  });

  // Regression: existing behavior still works
  it("allows select with multiple={false} to be reported as duplicate", () => {
    const fixture = `
      export function Test() {
        return (
          <form>
            <select name="size" multiple={false}><option>s</option></select>
            <select name="size"><option>l</option></select>
          </form>
        );
      }
    `;
    expect(scanFormFields("test.tsx", fixture)).toMatchObject([
      { kind: "name", value: "size", line: 6 },
    ]);
  });

  // Review 9baa2697: a marker in visible text must not ride on a real comment elsewhere in the form
  it("reports the duplicate when the only marker near it is visible text, even if another comment has a marker", () => {
    const fixture = `
      export function Test() {
        return (
          <form>
            <input name="q" />
            <span>{/* form-fields-allow one */}</span>
            <p>
              // form-fields-allow two
            </p>
            <input name="q" />
          </form>
        );
      }
    `;
    expect(scanFormFields("test.tsx", fixture)).toMatchObject([{ kind: "name", value: "q", line: 10 }]);
  });
});
