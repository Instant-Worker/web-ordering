import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Kasus uji #26 (kualitas kode: putaran perbaikan terukur), ditulis sebelum kodenya (tugas #47).
 *
 * Diukur di origin/main 3c529ff4, 1 Nov 2026: `npm run -s lint` = 0 error / 10 warning,
 * `npm run -s typecheck` = 0 error, dan `tests/counter-api.test.ts` + `tests/order-*.test.ts`
 * hijau 3 kali berturut-turut (177 tes) — tidak ada flaky yang bisa dibuktikan, jadi tidak ada
 * kasus flaky di sini; perintahnya dicatat di laporan, bukan dijadikan tes.
 *
 * Dua kasus pertama merah di main hari ini. Kasus terakhir menjaga agar perbaikannya tidak
 * dibayar dengan kerusakan lain.
 */

const root = fileURLToPath(new URL("..", import.meta.url));

type LintMessage = { ruleId: string | null; message: string; line: number };

/** Setiap temuan sebagai satu baris `berkas:baris aturan: pesan`, supaya kegagalan terbaca tanpa membuka JSON. */
function lint(...paths: string[]): string[] {
  const run = spawnSync(process.execPath, ["node_modules/eslint/bin/eslint.js", "--format", "json", ...paths], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (!run.stdout) throw new Error(`eslint tidak mengeluarkan apa pun: ${run.stderr}`);
  return (JSON.parse(run.stdout) as { filePath: string; messages: LintMessage[] }[]).flatMap((file) =>
    file.messages.map((m) => `${file.filePath.slice(root.length)}:${m.line} ${m.ruleId}: ${m.message}`),
  );
}

// eslint memindai seluruh src/ (±20 detik di laptop, ±157 detik di runner CI yang lambat saat suite berjalan paralel); batas bawaan 30 detik terlalu mepet.
const LINT_TEST_TIMEOUT = 300_000;

describe("kualitas kode (#26)", () => {
  it("lint src/ bersih: 0 error dan 0 warning (sebelum: 1 warning di src/server/crm/styles.ts)", () => {
    expect(lint("src")).toEqual([]);
  }, LINT_TEST_TIMEOUT);

  it("satu tempat menulis raster logo struk dari URL brand, bukan dua (sebelum: 2)", () => {
    const source = readFileSync(`${root}src/server/receipts/template.ts`, "utf8");
    expect(source.match(/insertInto\("receipt_images"\)[\s\S]{0,200}?source: "brand"/g) ?? []).toHaveLength(1);
  });

  it("tidak ada yang lain berubah: warning di tests/ tidak bertambah (sebelum: 9)", () => {
    expect(lint("tests")).toHaveLength(9);
  }, LINT_TEST_TIMEOUT);
});
