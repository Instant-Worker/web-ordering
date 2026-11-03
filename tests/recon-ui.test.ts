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
        expect(from, file).not.toMatch(/@\/server\/(order|payments|counter|pos)(\/|$)(?!midtrans\/recon-(payload|presets))/);
      }
    }
  });

  it("takes test orders out through the report filter every report uses", () => {
    expect(read("src/server/recon/level1.ts")).toContain("ordersWhere(scope, range)");
  });
});

describe("Rekonsiliasi upload (part b)", () => {
  const page = () => read(`${PAGE_DIR}/page.tsx`);
  const actions = () => read(`${PAGE_DIR}/actions.ts`);

  it("refuses a reversed range with a message instead of swapping it silently (T-REK-41)", () => {
    expect(page()).toContain("isReversedRange(");
    expect(page()).toMatch(/\{reversed && \(\s*<p className="admin-error" role="alert">/);
    expect(page()).toContain("reversed ? [] : await listLevel1");
  });

  it("shows the payout cards only when there is data behind them", () => {
    expect(page()).toMatch(/\{l2\?\.hasData && \(\s*<div className="crm-card">\s*<span className="recon-card-label">Belum dicairkan/);
    expect(page()).toMatch(/\{withFee\.length > 0 && \(\s*<div className="crm-card">\s*<span className="recon-card-label">Potongan Midtrans/);
    expect(page()).not.toMatch(/Rp ?0\b|Rp0/);
  });

  it("asks recon.read and recon.upload on the upload action, limits the rate, and takes only .csv", () => {
    const upload = actions().slice(actions().indexOf("export async function uploadAction"));
    expect(upload).toContain('hasPermission(access, "recon.read") || !hasPermission(access, "recon.upload")');
    expect(upload).toContain('consumeRate(db, "recon_upload_merchant", access.merchantId)');
    expect(upload).toContain("\\.csv$");
    expect(upload).toContain("access.merchantId");
    expect(upload).not.toMatch(/formData\.get\("merchant/);
    // The late-limit action goes through `run`, which asks both permissions as well.
    expect(actions()).toContain('return run("recon_late_saved"');
  });

  it("shows the upload form and the late limit only to people who may upload", () => {
    expect(page()).toMatch(/\{maps && \(\s*<>/);
    expect(page()).toContain("const maps = canUpload");
  });

  it("adds no dependency for spreadsheets or CSV", () => {
    const pkg = read("package.json");
    for (const name of ["xlsx", "exceljs", "papaparse", "csv-parse", "fast-csv", "sheetjs"]) expect(pkg).not.toContain(`"${name}"`);
  });

  it("labels the form, names both buttons, and says the starting map is an assumption", async () => {
    const { UploadForm } = await import("@/app/admin/(app)/m/[merchant]/reconciliation/UploadForm");
    const { MIDTRANS_PRESETS } = await import("@/server/payments/midtrans/recon-presets");
    const html = renderToStaticMarkup(
      createElement(UploadForm, { action: async () => ({}), maps: MIDTRANS_PRESETS, saved: { transaction_report: false, payout_report: false }, assumed: true }),
    );
    expect(html).toContain("Berkas CSV");
    expect(html).toMatch(/value="preview"[^>]*name="intent"/);
    expect(html).toMatch(/value="import"[^>]*name="intent"/);
    expect(html).toContain("Pemetaan awal ini asumsi");
    expect(html).toContain("Kolom potongan");
    expect(html).toContain("Kosongkan bila laporan tidak memuat potongan");
  });

  it("the Midtrans column names live in one data file, not in the matching or the page", () => {
    for (const file of ["src/lib/recon/settlement.ts", "src/lib/recon/level2.ts", "src/server/recon/upload.ts", "src/server/recon/level2.ts", `${PAGE_DIR}/page.tsx`]) {
      expect(read(file), file).not.toMatch(/"settlement_date"|"order_id"|"mdr"/);
    }
    expect(read("src/server/payments/midtrans/recon-presets.ts")).toContain("ASSUMPTION");
  });
});
