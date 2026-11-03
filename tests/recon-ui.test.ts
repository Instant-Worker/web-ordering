import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { formatIdr } from "@/lib/ordering/cart";
import type { ReconReason } from "@/lib/recon/level1";
import { reasonSentence, STATUS_TEXT } from "@/lib/recon/text";

vi.mock("server-only", () => ({}));

const PAGE_DIR = "src/app/admin/(app)/m/[merchant]/reconciliation";
const read = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");
const files = (dir: string): string[] =>
  readdirSync(path.join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));

describe("Rekonsiliasi wording", () => {
  const rp = (n: number) => formatIdr(n);
  it("writes one plain sentence per reason, with the amounts of the row", () => {
    expect(reasonSentence({ reason: "jumlah_beda", amount: 55000, actual: 55500, diff: 500 }, rp)).toBe("Pesanan Rp55.000, Midtrans mencatat Rp55.500. Selisih Rp500.");
    expect(reasonSentence({ reason: "jumlah_beda", amount: 21846, actual: 21845, diff: -1 }, rp)).toContain("Selisih Rp1.");
    const reasons: ReconReason[] = ["sesuai", "jumlah_beda", "jumlah_tidak_terbaca", "cek_status", "tanpa_bukti", "refund_berhasil", "status_refund_midtrans"];
    for (const reason of reasons) expect(reasonSentence({ reason, amount: 1000, actual: 1000, diff: 0 }, rp)).toMatch(/[.]$/);
  });

  it("says a status-checked payment was confirmed without a stored notification", () => {
    expect(reasonSentence({ reason: "cek_status", amount: 1000, actual: null, diff: 0 }, rp)).toBe("Dikonfirmasi lewat cek status Midtrans, tanpa notifikasi tersimpan.");
  });

  it("uses the design's status words", () => {
    expect(STATUS_TEXT).toEqual({ cocok: "Cocok", selisih_jumlah: "Selisih", perlu_dicek: "Perlu dicek", refund_chargeback: "Dikembalikan" });
  });

  it("does not promise what part (a) does not check", () => {
    const page = read(`${PAGE_DIR}/page.tsx`);
    expect(page).toContain("belum bukti uangnya sudah dicairkan atau sudah masuk rekening");
    expect(page).not.toMatch(/Rp ?0\b|Rp0/);
  });
});

describe("Rekonsiliasi screen", () => {
  it("gives the mark button a name that says which order it is for, and a labelled note field", async () => {
    const { ExplainForm } = await import("@/app/admin/(app)/m/[merchant]/reconciliation/ExplainForm");
    const noop = async () => ({});
    const html = renderToStaticMarkup(createElement(ExplainForm, { orderNo: "A010", explained: false, explain: noop, undo: noop }));
    expect(html).toContain('aria-label="Tandai sudah dijelaskan, pesanan A010"');
    expect(html).toContain("Catatan (boleh kosong)");
    expect(html).toContain('maxLength="300"');
    expect(renderToStaticMarkup(createElement(ExplainForm, { orderNo: "A010", explained: true, explain: noop, undo: noop }))).toContain("Batalkan tanda, pesanan A010");
  });

  it("is behind recon.read on the page and recon.read plus recon.upload on the actions", () => {
    expect(read(`${PAGE_DIR}/page.tsx`)).toContain('requireReportAccess(slug, "recon.read")');
    const actions = read(`${PAGE_DIR}/actions.ts`);
    expect(actions).toContain('hasPermission(access, "recon.read")');
    expect(actions).toContain('hasPermission(access, "recon.upload")');
    expect(read(`${PAGE_DIR}/page.tsx`)).toContain('hasPermission(access, "recon.upload")');
  });

  it("keeps status-checked rows out of Perlu dicek and offers them as a filter", () => {
    const page = read(`${PAGE_DIR}/page.tsx`);
    expect(page).toContain('cek_status: "Lewat cek status"');
    expect(page).toContain('r.reason === "cek_status"');
    expect(page).toContain("const open = rows.filter((r) => r.status !== \"cocok\" && !r.explained)");
  });

  it("shows the mark button only to people with recon.upload", () => {
    expect(read(`${PAGE_DIR}/page.tsx`)).toMatch(/canMark && r\.status !== "cocok"/);
  });
});

describe("Rekonsiliasi only reads (H-1)", () => {
  const server = files("src/server/recon").filter((f) => f.endsWith(".ts"));
  it("has no write to orders, payments, refunds or webhook_events and imports no order or payment write module", () => {
    expect(server.length).toBeGreaterThan(0);
    for (const file of [...server, `${PAGE_DIR}/actions.ts`]) {
      const code = read(file);
      expect(code, file).not.toMatch(/(insertInto|updateTable|deleteFrom)\(\s*"(orders|order_items|payments|refunds|webhook_events|order_discounts)"/);
      expect(code, file).not.toMatch(/(INSERT INTO|UPDATE|DELETE FROM)\s+(orders|order_items|payments|refunds|webhook_events)\b/i);
      for (const [, from] of code.matchAll(/from "(@\/server\/[^"]+)"/g)) {
        expect(from, file).not.toMatch(/@\/server\/(order|payments|counter|pos)(\/|$)(?!midtrans\/recon-payload)/);
      }
    }
  });

  it("takes test orders out through the report filter every report uses", () => {
    expect(read("src/server/recon/level1.ts")).toContain("ordersWhere(scope, range)");
  });
});

describe("Rekonsiliasi marks, dates and note field (smoke fixes)", () => {
  it("writes who marked a row and when, with the time in WIB", async () => {
    const { explainedLine } = await import("@/lib/recon/text");
    // 17:30 UTC on 3 Nov is 00:30 on 4 Nov in Jakarta.
    const line = explainedLine("Rina", new Date("2026-11-03T17:30:00Z"), "sudah dijelaskan owner");
    expect(line).toMatch(/^Sudah dijelaskan oleh Rina pada 4 Nov 2026,? 00[.:]30 WIB: sudah dijelaskan owner$/);
    expect(explainedLine(null, new Date("2026-11-03T03:05:00Z"), null)).toMatch(/oleh staf pada 3 Nov 2026,? 10[.:]05 WIB\.$/);
    expect(read(`${PAGE_DIR}/page.tsx`)).toContain("explainedLine(r.explained.byName, r.explained.at, r.explained.note)");
  });

  it("refuses a reversed range with a message instead of swapping it (T-REK-41)", async () => {
    const { isReversedRange, REVERSED_RANGE_MESSAGE } = await import("@/lib/recon/range");
    expect(isReversedRange("2026-11-05", "2026-11-02")).toBe(true);
    expect(isReversedRange("2026-11-02", "2026-11-02")).toBe(false);
    expect(isReversedRange("2026-11-02", "2026-11-05")).toBe(false);
    expect(isReversedRange(null, "2026-11-02")).toBe(false);
    expect(isReversedRange("bukan-tanggal", "2026-11-02")).toBe(false);
    expect(REVERSED_RANGE_MESSAGE).toContain("tidak boleh sebelum");
    const page = read(`${PAGE_DIR}/page.tsx`);
    expect(page).toContain("isReversedRange(first(query.from), first(query.to))");
    // No list is read for a reversed range.
    expect(page).toContain("reversed ? [] : await listLevel1(db, scope, filter)");
    expect(page).toContain('role="alert"');
  });

  it("gives the note field the full width and a 48 px height at phone width", () => {
    const css = read(`${PAGE_DIR}/recon.css`);
    expect(css).toMatch(/\.recon-explain input \{[^}]*width: 100%;[^}]*min-height: 48px/);
    expect(css).toMatch(/\.recon-explain \.admin-button \{[^}]*width: 100%/);
  });
});
