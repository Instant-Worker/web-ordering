import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hasAllowReason, scanFormFields } from "../scripts/ci/form-fields";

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

  it("allows sibling guards that contradict each other", () => {
    const fixture = `
      export function Note({ show, canAdd, ok }: { show: boolean; canAdd: boolean; ok: boolean }) {
        return (
          <form>
            {show && <input id="note" name="note" />}
            {!show && <input id="note" name="note" readOnly />}
            {canAdd ? <input id="a" name="a" /> : null}
            {canAdd ? null : <input id="a" name="a" readOnly />}
            {(!ok && canAdd) && <p id="hint">Tambah</p>}
            {ok && <p id="hint">Simpan</p>}
            {ok || <p id="why">Belum</p>}
            {ok && <p id="why">Sudah</p>}
          </form>
        );
      }`;
    expect(scanFormFields("Note.tsx", fixture)).toEqual([]);
  });

  it("still reports siblings whose guards can both hold", () => {
    const fixture = `
      export function Note({ show, ready, step }: { show: boolean; ready: boolean; step: number }) {
        return (
          <form>
            {show && <input id="note" name="note" />}
            {ready && <input id="note" name="note" />}
            {step === 1 && <p id="step">Satu</p>}
            {step === 2 && <p id="step">Dua</p>}
          </form>
        );
      }`;
    // Different conditions are not compared by meaning: step === 1 and step === 2 are not known to be exclusive.
    expect(scanFormFields("Note.tsx", fixture)).toMatchObject([
      { kind: "id", value: "note", line: 6 },
      { kind: "name", value: "note", line: 6 },
      { kind: "id", value: "step", line: 8 },
    ]);
  });

  it("allows image buttons, a multiple select and fields per row to share a name", () => {
    const fixture = `
      export function Bulk({ ids }: { ids: string[] }) {
        return (
          <form>
            <input type="image" name="act" src="/a.png" alt="Simpan" />
            <input type="image" name="act" src="/b.png" alt="Hapus" />
            <select name="tags" multiple><option>a</option></select>
            <select name="tags" multiple><option>b</option></select>
            {ids.map((v) => <input key={v} type="hidden" name="ids" value={v} />)}
          </form>
        );
      }`;
    expect(scanFormFields("Bulk.tsx", fixture)).toEqual([]);
  });

  it("compares the fields of one .map() row with each other and with fields outside any row", () => {
    const oneRow = `
      export function Rows({ rows }: { rows: { id: string }[] }) {
        return (
          <form>
            {rows.map((r) => (
              <div key={r.id}><input name="q" /><input name="q" /></div>
            ))}
          </form>
        );
      }`;
    expect(scanFormFields("Rows.tsx", oneRow)).toMatchObject([{ kind: "name", value: "q", line: 6, firstLine: 6 }]);

    const rowAndOutside = `
      export function Rows({ rows }: { rows: { id: string }[] }) {
        return (
          <form>
            {rows.map((r) => <input key={r.id} name="q" />)}
            <input name="q" />
          </form>
        );
      }`;
    expect(scanFormFields("Rows.tsx", rowAndOutside)).toMatchObject([{ kind: "name", value: "q", line: 6, firstLine: 5 }]);

    const twoMaps = `
      export function Rows({ a, b }: { a: string[]; b: string[] }) {
        return (
          <form>
            {a.map((v) => <input key={v} type="hidden" name="ids" value={v} />)}
            {b.map((v) => <input key={v} type="hidden" name="ids" value={v} />)}
          </form>
        );
      }`;
    expect(scanFormFields("Rows.tsx", twoMaps)).toEqual([]);
  });

  it("does not take a shadowing .map() parameter as the outer guard", () => {
    const fixture = `
      export function Shadow({ on, other }: { on: boolean; other: boolean[] }) {
        return (
          <form>
            {on && <input name="q" />}
            {other.map((on: boolean) => !on && <input name="q" />)}
          </form>
        );
      }`;
    expect(scanFormFields("Shadow.tsx", fixture)).toMatchObject([{ kind: "name", value: "q", line: 6, firstLine: 5 }]);
  });

  it("still reports a duplicate name on a select with multiple={false}", () => {
    const fixture = `
      export function One() {
        return (
          <form>
            <select name="size" multiple={false}><option>s</option></select>
            <select name="size"><option>l</option></select>
          </form>
        );
      }`;
    expect(scanFormFields("One.tsx", fixture)).toMatchObject([{ kind: "name", value: "size", line: 6 }]);
  });

  it("honours form-fields-allow with a reason, on the line or the line above", () => {
    const fixture = `
      export function Known() {
        return (
          <form>
            <input id="q" name="q" />
            <input id="q" name="q" /> {/* form-fields-allow kedua kolom diisi oleh skrip lama */}
            {/* form-fields-allow id dibaca oleh tes e2e lama */}
            <input id="q" />
          </form>
        );
      }`;
    expect(scanFormFields("Known.tsx", fixture)).toEqual([]);
  });

  it("ignores form-fields-allow without a reason", () => {
    const fixture = `
      export function Bare() {
        return (
          <form>
            <input id="q" name="q" />
            <input id="q" name="q" /> {/* form-fields-allow */}
            <input id="r" />
            <input id="r" /> // form-fields-allow
          </form>
        );
      }`;
    expect(scanFormFields("Bare.tsx", fixture)).toMatchObject([
      { kind: "id", value: "q", line: 6 },
      { kind: "name", value: "q", line: 6 },
      { kind: "id", value: "r", line: 8 },
    ]);
    expect(hasAllowReason("{/* form-fields-allow */}")).toBe(false);
    expect(hasAllowReason("// form-fields-allow   ")).toBe(false);
    expect(hasAllowReason("// form-fields-allow alasan")).toBe(true);
    expect(hasAllowReason('<p>form-fields-allow alasan</p>')).toBe(false);
  });

  it("does not take the allow marker inside a string", () => {
    const fixture = `
      export function Quoted() {
        return (
          <form>
            <input name="q" />
            <p title="// form-fields-allow alasan lama">x</p>
            <input name="q" />
          </form>
        );
      }`;
    expect(scanFormFields("Quoted.tsx", fixture)).toMatchObject([{ kind: "name", value: "q", line: 7, firstLine: 5 }]);
    expect(hasAllowReason('<p title="// form-fields-allow alasan">x</p>')).toBe(false);
    expect(hasAllowReason('<a href="http://contoh.id/form-fields-allow alasan">x</a>')).toBe(false);
    expect(hasAllowReason("  // form-fields-allow alasan")).toBe(true);
    expect(hasAllowReason('<input name="q" /> {/* form-fields-allow alasan */}')).toBe(true);
  });

  it("frees a name only for a bare or {true} multiple on a select (#532)", () => {
    const dynamic = `
      export function Size({ multi }: { multi: boolean }) {
        return (
          <form>
            <select name="size" multiple={multi}><option>s</option></select>
            <select name="size"><option>l</option></select>
          </form>
        );
      }`;
    expect(scanFormFields("Size.tsx", dynamic)).toMatchObject([{ kind: "name", value: "size", line: 6, firstLine: 5 }]);
    const inputs = `
      export function Files() {
        return (
          <form>
            <input name="file" type="file" multiple />
            <input name="file" type="file" multiple />
          </form>
        );
      }`;
    expect(scanFormFields("Files.tsx", inputs)).toMatchObject([{ kind: "name", value: "file", line: 6, firstLine: 5 }]);
    const literal = `
      export function Tags() {
        return (
          <form>
            <select name="tags" multiple={true}><option>a</option></select>
            <select name="tags" multiple={true}><option>b</option></select>
          </form>
        );
      }`;
    expect(scanFormFields("Tags.tsx", literal)).toEqual([]);
  });

  it("compares visible fields of two different .map() lists (#532)", () => {
    const fixture = `
      export function Rows({ a, b }: { a: string[]; b: string[] }) {
        return (
          <form>
            {a.map((v) => <input key={v} name="qty" />)}
            {b.map((v) => <input key={v} name="qty" />)}
          </form>
        );
      }`;
    expect(scanFormFields("Rows.tsx", fixture)).toMatchObject([{ kind: "name", value: "qty", line: 6, firstLine: 5 }]);
  });

  it("still compares visible fields of two sibling lists inside one outer row (#532)", () => {
    const fixture = `
      export function Rows({ rows, a, b }: { rows: { id: string }[]; a: string[]; b: string[] }) {
        return (
          <form>
            {rows.map((r) => (
              <div key={r.id}>
                {a.map((v) => <input key={v} name="qty" />)}
                {b.map((w) => <input key={w} name="qty" />)}
              </div>
            ))}
          </form>
        );
      }`;
    expect(scanFormFields("Rows.tsx", fixture)).toMatchObject([{ kind: "name", value: "qty", line: 8, firstLine: 7 }]);
    // The hidden per-row shapes the outer exception was written for stay free.
    const hidden = fixture.replaceAll('<input key={v} name="qty" />', '<input key={v} type="hidden" name="qty" />').replaceAll('<input key={w} name="qty" />', '<input key={w} type="hidden" name="qty" />');
    expect(scanFormFields("Rows.tsx", hidden)).toEqual([]);
  });

  it("reports a select with multiple written as an empty string (#532)", () => {
    const fixture = `
      export function Size() {
        return (
          <form>
            <select name="size" multiple=""><option>s</option></select>
            <select name="size"><option>l</option></select>
          </form>
        );
      }`;
    expect(scanFormFields("Size.tsx", fixture)).toMatchObject([{ kind: "name", value: "size", line: 6, firstLine: 5 }]);
  });

  it("does not take the allow marker written as visible text (#532)", () => {
    expect(hasAllowReason("<p>// form-fields-allow alasan</p>")).toBe(false);
    expect(hasAllowReason("<p>{/* form-fields-allow alasan */}</p>")).toBe(true);
    expect(hasAllowReason("<span>{/* form-fields-allow alasan */}</span>")).toBe(true);
    expect(hasAllowReason("const f = () => // form-fields-allow alasan")).toBe(true);
    const fixture = `
      export function Text() {
        return (
          <form>
            <input name="q" />
            <p>// form-fields-allow alasan</p><input name="q" />
          </form>
        );
      }`;
    expect(scanFormFields("Text.tsx", fixture)).toMatchObject([{ kind: "name", value: "q", line: 6, firstLine: 5 }]);
    const attribute = `
      export function Text() {
        return (
          <form>
            <input name="q" />
            <p title="a>b">// form-fields-allow alasan</p><input name="q" />
          </form>
        );
      }`;
    expect(scanFormFields("Text.tsx", attribute)).toMatchObject([{ kind: "name", value: "q", line: 6, firstLine: 5 }]);
  });

  it("does not take the allow marker written as visible text on its own line (#722 review)", () => {
    const wrapped = `
      export function Cell() {
        return (
          <form>
            <input name="q" />
            <td>
              // form-fields-allow alasan
              <input name="q" />
            </td>
          </form>
        );
      }`;
    expect(scanFormFields("Cell.tsx", wrapped)).toMatchObject([{ kind: "name", value: "q", line: 8, firstLine: 5 }]);
    // A real comment on its own line, and a reason that mentions a closing tag, still count.
    const comment = `
      export function Cell() {
        return (
          <form>
            <input name="q" />
            {/* form-fields-allow ditutup oleh </td> di templat lama */}
            <input name="q" />
          </form>
        );
      }`;
    expect(scanFormFields("Cell.tsx", comment)).toEqual([]);
    expect(hasAllowReason("// form-fields-allow ditutup oleh </td>")).toBe(true);
  });

  it("allows the shapes the repo relies on (ConsentButtons, PerformanceCard, OrderControls)", () => {
    // ConsentButtons: two submit buttons answer one question under one name.
    const consent = `
      export function ConsentButtons({ state }: { state: { answer?: string } }) {
        if (state.answer) return <p role="status">Terima kasih.</p>;
        return (
          <form>
            <button type="submit" name="answer" value="accept">Setuju</button>
            <button type="submit" name="answer" value="decline">Tolak</button>
          </form>
        );
      }`;
    // PerformanceCard: the empty state returns early with the same heading id as the full card.
    const performance = `
      export function PerformanceCard({ p }: { p: { empty: boolean } }) {
        if (p.empty) {
          return <section aria-labelledby="perf-title"><h2 id="perf-title">Performa 7 hari terakhir</h2></section>;
        }
        const kpis = [1, 2, 3];
        return <section aria-labelledby="perf-title"><h2 id="perf-title">Performa 7 hari terakhir</h2>{kpis.length}</section>;
      }`;
    // OrderControls: PaymentIntro returns one heading for online payment and another for the rest.
    const order = `
      export function PaymentIntro({ payment }: { payment: string }) {
        if (payment === "online") {
          return <div><h2 id="payment-method-heading">Bayar online</h2></div>;
        }
        return <><div><h2 id="payment-method-heading">{payment === "bill" ? "Bayar di tagihan" : "Bayar di kasir"}</h2></div></>;
      }`;
    expect(scanFormFields("ConsentButtons.tsx", consent)).toEqual([]);
    expect(scanFormFields("PerformanceCard.tsx", performance)).toEqual([]);
    expect(scanFormFields("OrderControls.tsx", order)).toEqual([]);
    for (const file of [
      "src/app/admin/ringkasan-harian/setuju/[token]/ConsentButtons.tsx",
      "src/app/admin/(app)/m/[merchant]/_home/PerformanceCard.tsx",
      "src/components/ordering/OrderControls.tsx",
      "src/app/admin/(app)/m/[merchant]/stores/page.tsx",
    ]) {
      expect(scanFormFields(file, readFileSync(file, "utf8"))).toEqual([]);
    }
  });
});
