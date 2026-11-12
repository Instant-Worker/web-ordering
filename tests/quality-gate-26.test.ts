import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Kasus uji #26 (kualitas kode: putaran perbaikan terukur), ditulis sebelum kodenya (tugas #47).
 *
 * Dua kasus lint dipindah ke `npm run lint` (package.json): src/ 0 warning, selain src/ paling banyak 4.
 * Sebagai tes, keduanya menjalankan eslint dua kali lagi di job Test, ±50 detik di laptop dan sampai
 * ±157 detik di runner CI yang sibuk, padahal job Lint and typecheck sudah menjalankan eslint.
 */

const root = fileURLToPath(new URL("..", import.meta.url));

describe("kualitas kode (#26)", () => {
  it("satu tempat menulis raster logo struk dari URL brand, bukan dua (sebelum: 2)", () => {
    const source = readFileSync(`${root}src/server/receipts/template.ts`, "utf8");
    expect(source.match(/insertInto\("receipt_images"\)[\s\S]{0,200}?source: "brand"/g) ?? []).toHaveLength(1);
  });
});
