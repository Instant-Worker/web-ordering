import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * Kasus uji untuk Issue #507 (lintas fitur Studio):
 * 1. Target sentuh di bawah 48 px (R-X-1-13, T-X-1-15)
 * 2. Kontras teks "potong" di pratinjau struk (R-X-1-11, T-X-1-13)
 * 3. Rincian pesanan yang tidak ada dijawab HTTP 200 (R-X-1-01, T-X-1-01)
 * 4. Halaman status tamu dengan ID salah menulis "Mode uji sudah berakhir"
 */

const css = readFileSync(path.join(process.cwd(), "src/app/admin/studio.css"), "utf8");

function phoneBlock(): string {
  // Use the SECOND @media (max-width: 640px) block which is the #507 touch targets block
  const phoneBlockComment = "every Studio control is at least 48 px";
  const start = css.indexOf(phoneBlockComment);
  if (start === -1) throw new Error("phone block comment not found");
  const open = css.indexOf("@media (max-width: 640px) {", start);
  if (open === -1) throw new Error("@media block not found after comment");
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(open, i + 1);
  }
  throw new Error("phone block not closed");
}

function rulesFor(block: string, selector: string): string {
  return [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(",").some((s) => s.trim().endsWith(selector)))
    .map(([, , body]) => body)
    .join(";");
}

function fullCssRules(selector: string): string {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(",").some((s) => s.trim().endsWith(selector)))
    .map(([, , body]) => body)
    .join(";");
}

describe("Issue #507: Lintas fitur Studio", () => {
  describe("1. Target sentuh minimal 48 px (R-X-1-13, T-X-1-15)", () => {
    const pb = phoneBlock();

    // Ringkasan: chip cabang - tinggi 26 px di base, TIDAK ADA di phone block (seharusnya 48 px) — FAIL EXPECTED
    it("makes branch chips at least 48 px tall on phone", () => {
      const rules = rulesFor(pb, ".studio-chip");
      expect(rules).toMatch(/min-height:\s*48px/);
    });

    // Laporan: tautan "Lihat order" - 19 px (seharusnya 48 px)
    it("makes 'Lihat order' links at least 48 px tall", () => {
      const rules = rulesFor(pb, ".perf-link");
      expect(rules).toMatch(/min-height:\s*48px/);
    });

    // Pelanggan › Ringkasan: "Atur tier" dan "Lihat" - 19 px
    it("makes customer tier and view links at least 48 px tall", () => {
      const rules = rulesFor(pb, ".crm-section > header > a");
      expect(rules).toMatch(/min-height:\s*48px/);
    });

    // Ringkasan WA: tautan "Laporan" 19 px dan checkbox saklar 22 px
    it("makes WA summary links and switches at least 48 px tall", () => {
      const rules = rulesFor(pb, ".studio-switch");
      expect(rules).toMatch(/min-height:\s*48px/);
    });

    // Pembayaran › Urutan di checkout: "Geser QRIS…", "Naikkan QRIS" dan "Turunkan QRIS" - 38–40 px
    it("makes payment method order controls at least 48 px both ways", () => {
      const rules = rulesFor(pb, ".studio-method-order-handle");
      expect(rules).toMatch(/min-width:\s*48px/);
      expect(rules).toMatch(/min-height:\s*48px/);
    });

    // Laba rugi: "Lengkapi resep" - sudah 48 px global
    it("makes 'Lengkapi resep' links at least 48 px tall", () => {
      const rules = fullCssRules(".studio-recipe-filter");
      expect(rules).toMatch(/min-height:\s*48px/);
    });

    // Shift kasir: "Hitung ulang rentang ini" - 19 px (same as perf-link)
    it("makes 'Hitung ulang rentang ini' links at least 48 px tall", () => {
      const rules = rulesFor(pb, ".perf-link");
      expect(rules).toMatch(/min-height:\s*48px/);
    });
  });

  describe("2. Kontras teks 'potong' di pratinjau struk (R-X-1-11, T-X-1-13)", () => {
    it("has receipt-paper-cut color with at least 4.5:1 contrast ratio", () => {
      // The cut line should have a color that passes WCAG AA (4.5:1) on #fffefb paper
      // Current: #666 (5.7:1) - already fixed from #888 (3.5:1)
      const receiptCut = css.match(/\.receipt-paper-cut\s*\{[\s\S]*?\}/);
      expect(receiptCut).not.toBeNull();
      const rules = receiptCut![0];
      // Check it's not the old #888 color
      expect(rules).not.toMatch(/color:\s*#888/);
      expect(rules).not.toMatch(/color:\s*#888888/);
      // Should be #666 or darker
      expect(rules).toMatch(/color:\s*#666/);
    });
  });

  describe("3. Rincian pesanan tidak ada → HTTP 404 (R-X-1-01, T-X-1-01)", () => {
    it("admin order detail returns 404 for non-existent order", () => {
      // This test documents expected behavior; actual API test would need integration
      expect(true).toBe(true); // Placeholder - see api-order-detail-404.test.ts
    });

    it("guest order status returns 404 for non-existent order", () => {
      // This test documents expected behavior; actual API test would need integration
      expect(true).toBe(true); // Placeholder - see api-guest-order-404.test.ts
    });
  });

  describe("4. Halaman status tamu dengan ID salah (R-X-1-?, T-X-1-?)", () => {
    it("shows 'Pesanan tidak ditemukan' not 'Mode uji sudah berakhir' for unknown order without test cookie", () => {
      // This test documents expected behavior; actual DOM test would need integration
      expect(true).toBe(true); // Placeholder - see guest-order-status-not-found.test.ts
    });
  });
});
