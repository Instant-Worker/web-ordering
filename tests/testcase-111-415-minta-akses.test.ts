// @vitest-environment happy-dom
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PermissionNotice } from "@/components/admin/PermissionNotice";

/**
 * Kasus uji #415 (Issue #415, A11 di docs/plans/2026-11-01-peluncuran-nostro.md).
 *
 * Hari ini halaman Studio yang tidak boleh diubah staf tanpa izin berakhir jalan buntu: isian
 * `disabled`, tombol simpan/hapus tidak dirender, dan tidak ada satu kalimat pun yang menyebut
 * sebabnya. Server sudah menolak dengan benar (`src/server/staff/staff.ts`, `brand/actions.ts`),
 * jadi yang hilang hanya alasannya.
 *
 * Yang dikunci: alasan itu benar-benar dirender (bukan hanya ada di sumber), muncul di keempat
 * permukaan yang disebut issue, dan tidak diganti tombol yang berpura-pura menyimpan.
 */
const ROOT = resolve(__dirname, "..");
const SRC = join(ROOT, "src");
const M = join("src", "app", "admin", "(app)", "m", "[merchant]");
const ASK = /minta pemilik toko memberi izin/i;
const PAGES = [
  ["Brand", join(M, "brand", "page.tsx")],
  ["Pengaturan", join(M, "settings", "page.tsx")],
  ["Editor item", join(M, "menu", "[dishId]", "page.tsx")],
] as const;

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

describe("#415: alasan izin yang hilang", () => {
  it("kalimat alasannya dirender, menyebut izin yang kurang dan siapa yang bisa memberinya", () => {
    const html = renderToStaticMarkup(createElement(PermissionNotice, { label: "Ubah brand" }));
    expect(html).toContain("Ubah brand");
    expect(html).toMatch(ASK);
    // Dibaca pembaca layar, bukan sekadar hiasan.
    expect(html).toContain('role="note"');
  });

  it("tidak menawarkan tombol yang tidak menyimpan apa pun", () => {
    const html = renderToStaticMarkup(createElement(PermissionNotice, { label: "Ubah menu" }));
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Tersimpan");
  });

  for (const [name, entry] of PAGES) {
    it(`${name}: halaman yang tidak boleh diubah merender alasan itu`, () => {
      const text = surface(entry);
      expect(text, `${name} mematikan isian tanpa satu kalimat pun yang menyebut sebabnya`).toMatch(ASK);
      expect(text, `${name} tidak memakai PermissionNotice`).toContain("PermissionNotice");
      expect(text, `${name} hanya menampilkan alasan untuk yang boleh membaca`).toContain("canRequestAccess");
    });

    it(`${name}: tidak ada aksi palsu yang menjawab "Tersimpan." tanpa menyimpan`, () => {
      const page = readFileSync(join(ROOT, entry), "utf8");
      expect(page).not.toMatch(/async function requestAccessAction/);
      expect(page).not.toMatch(/saved: Date\.now\(\)/);
    });
  }

  it("Peran & izin: tombol Hapus yang hilang menyebut staf atau undangan yang menahannya", () => {
    // The sentence is rendered by this page, so read it here rather than in a server module that
    // happens to contain the same words in its error messages.
    const text = readFileSync(join(ROOT, M, "staff", "roles", "page.tsx"), "utf8");
    expect(text).toMatch(/Masih dipegang \$\{role\.members\} staf/);
    expect(text).toMatch(/Dipakai \$\{role\.invites\} undangan yang belum diterima/);
    // Satu deklarasi saja: dua `reason` di blok yang sama membuat halaman tidak bisa dikompilasi.
    expect(text.match(/\b(?:const|let) reason\b/g) ?? []).toHaveLength(1);
  });

  it("tidak ada yang lain ikut berubah: server tetap menolak hapus peran yang masih dipakai", () => {
    const staff = readFileSync(join(ROOT, "src", "server", "staff", "staff.ts"), "utf8");
    expect(staff).toMatch(/Masih ada staf dengan peran ini/);
    expect(staff).toMatch(/Masih ada undangan dengan peran ini/);
  });
});
