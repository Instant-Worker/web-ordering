import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Kasus uji #415 (Issue #415, A11 di docs/plans/2026-11-01-peluncuran-nostro.md).
 *
 * Hari ini halaman Studio yang tidak boleh diubah staf tanpa izin berakhir jalan buntu: isian
 * `disabled`, tombol simpan/hapus tidak dirender, dan tidak ada satu kalimat pun yang menyebut
 * sebabnya maupun jalan keluarnya. Server sudah menolak dengan benar (`src/server/staff/staff.ts`,
 * `brand/actions.ts`), jadi yang hilang hanya penjelasan dan tombol "Minta akses".
 *
 * Yang dikunci di sini: dari keempat permukaan yang disebut issue, teks "Minta akses" harus bisa
 * dicapai pembaca (boleh lewat komponen bersama yang diimpor halaman), dan tombol Hapus peran yang
 * disembunyikan harus menyebut apakah peran itu masih dipegang staf atau dipakai undangan.
 */
const ROOT = resolve(__dirname, "..");
const SRC = join(ROOT, "src");
const M = join("src", "app", "admin", "(app)", "m", "[merchant]");
const ASK = /minta akses/i;

function resolveImport(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? join(SRC, specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(from), specifier)
      : null;
  if (base === null) return null;
  const candidates = [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx"), base];
  return candidates.find((candidate) => statSync(candidate, { throwIfNoEntry: false })?.isFile()) ?? null;
}

/** Sumber sebuah halaman plus setiap berkas `src` yang diimpornya, supaya teks boleh pindah ke komponen bersama. */
function surface(entry: string): string {
  const seen = new Set<string>();
  const read = (file: string): string => {
    if (seen.has(file)) return "";
    seen.add(file);
    const text = readFileSync(file, "utf8");
    const children = [...text.matchAll(/from "([^"]+)"/g)]
      .map((match) => resolveImport(file, match[1]))
      .filter((child): child is string => child !== null)
      .map(read);
    return [text, ...children].join("\n");
  };
  return read(join(ROOT, entry));
}

describe("#415: aksi Studio tanpa izin tidak berakhir jalan buntu", () => {
  it("Brand: staf tanpa `brand.manage` menemukan jalan \"Minta akses\"", () => {
    const text = surface(join(M, "brand", "page.tsx"));
    expect(ASK.test(text), "halaman Brand tidak menyebut \"Minta akses\" di mana pun yang bisa dibaca staf").toBe(true);
  });

  it("Pengaturan: staf yang hanya boleh membaca menemukan jalan \"Minta akses\"", () => {
    const text = surface(join(M, "settings", "page.tsx"));
    expect(ASK.test(text), "halaman Pengaturan mematikan isian tanpa alasan dan tanpa \"Minta akses\"").toBe(true);
  });

  it("Editor item: kasir yang tidak boleh mengubah item menemukan jalan \"Minta akses\"", () => {
    const text = surface(join(M, "menu", "[dishId]", "page.tsx"));
    expect(ASK.test(text), "editor item mengunci isian dan tetap menulis \"Tersimpan\" tanpa alasan").toBe(true);
  });

  it("Peran & izin: tombol Hapus yang hilang menyebut staf atau undangan yang menahannya", () => {
    // The sentence is rendered by this page, so read it here rather than in a server module that
    // happens to contain the same words in its error messages.
    const text = readFileSync(join(ROOT, M, "staff", "roles", "page.tsx"), "utf8");
    expect(text).toMatch(/(masih dipegang|dipegang \d+ staf|masih ada staf)/i);
    expect(text).toMatch(/undangan/i);
  });

  it("tidak ada yang lain ikut berubah: server tetap menolak hapus peran yang masih dipakai", () => {
    const staff = readFileSync(join(ROOT, "src", "server", "staff", "staff.ts"), "utf8");
    expect(staff).toMatch(/Masih ada staf dengan peran ini/);
    expect(staff).toMatch(/Masih ada undangan dengan peran ini/);
  });
});
