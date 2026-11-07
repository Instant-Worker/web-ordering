import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Kasus uji #124 (dari issue #415): impor 'ShieldAlert' tak terpakai di editor item.
 * CI main merah sejak merge PR #819 (04 Nov 2026 08:45 WIB).
 * Bukti: lint src melaporkan warning 'ShieldAlert' is defined but never used
 * di src/app/admin/(app)/m/[merchant]/menu/[dishId]/page.tsx baris 2.
 *
 * Tes ini MERAH di origin/main sekarang (warning ada). Tes akan HIJAU setelah
 * perbaikan tugas #124 menghapus impor yang tak terpakai.
 * Daftarkan sebagai test.todo supaya tidak memblokir merge; PR perbaikan akan
 * mengaktifkannya (todo -> aktif).
 */

const root = fileURLToPath(new URL("..", import.meta.url));

function lintFile(file: string): string[] {
  const run = spawnSync(process.execPath, [
    "node_modules/eslint/bin/eslint.js",
    "--format", "json",
    file
  ], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (!run.stdout) throw new Error(`eslint tidak mengeluarkan apa pun: ${run.stderr}`);
  return (JSON.parse(run.stdout) as { filePath: string; messages: { ruleId: string | null; message: string; line: number }[] }[])
    .flatMap((f) => f.messages.map((m) => `${f.filePath.slice(root.length)}:${m.line} ${m.ruleId}: ${m.message}`));
}

describe("impor ShieldAlert tak terpakai (#124)", () => {
  const targetFile = "src/app/admin/(app)/m/[merchant]/menu/[dishId]/page.tsx";

  it.todo("lint targetFile: 0 warning @typescript-eslint/no-unused-vars untuk ShieldAlert", () => {
    const findings = lintFile(targetFile);
    const shieldAlertWarnings = findings.filter(f => f.includes("ShieldAlert") && f.includes("no-unused-vars"));
    expect(shieldAlertWarnings).toHaveLength(0);
  });

  it.todo("lint targetFile: impor ShieldAlert tidak ada di file", () => {
    const findings = lintFile(targetFile);
    const shieldAlertWarnings = findings.filter(f => f.includes("ShieldAlert"));
    expect(shieldAlertWarnings).toHaveLength(0);
  });

  it.todo("tidak ada yang lain berubah: warning di tests/ tidak bertambah", () => {
    const run = spawnSync(process.execPath, [
      "node_modules/eslint/bin/eslint.js",
      "--format", "json",
      "tests"
    ], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (!run.stdout) throw new Error(`eslint tidak mengeluarkan apa pun: ${run.stderr}`);
    const testWarnings = (JSON.parse(run.stdout) as { filePath: string; messages: { severity: number }[] }[])
      .flatMap(f => f.messages.filter(m => m.severity === 1).length)
      .reduce((a, b) => a + b, 0);
    // Baseline warning di tests/ sebelum perbaikan (dihitung manual dari output lint)
    expect(testWarnings).toBeLessThanOrEqual(12);
  });
});
