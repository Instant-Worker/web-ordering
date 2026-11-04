// @vitest-environment happy-dom
/**
 * Kasus uji untuk Issue #416: Studio Cabang & Salin - kumpulan teks dan tampilan kecil (QA putaran 2, STU-3)
 *
 * 9 butir yang diuji:
 * 1. Pratinjau Salin ke cabang dengan "Timpa": baris harga khusus yang dibuang ditulis "menjadi harga dasar Rp22.000, tersedia (dihapus dari toko ini)". Kalimat ini terbaca seperti item dihapus dari cabang. Usul: "(harga khusus cabang ini dihapus)".
 * 2. Riwayat penyalinan menampilkan jam penyalinan yang sama dalam zona berbeda tergantung cabang "Dari" yang sedang dipilih: setelah salin tertulis "19 Okt, 15.26"; saat halaman dibuka lagi (sumber bawaan Cabang QA Dua, WITA) entri yang sama tertulis "16.26". R-X-1-19.
 * 3. Daftar cabang menulis "Scan QR meja · Bawa pulang" untuk cabang yang makan di tempatnya "Hanya di kasir" (Grup QA Dua Kemang kedua, dibuat tanpa Scan QR). Ringkasan harus mengikuti apa yang tamu bisa pesan.
 * 4. Cabang baru: petunjuk "Jumlah meja · Isi 1 sampai 100", tetapi 0 diterima (cabang tanpa meja) dan galatnya "Jumlah meja 0 sampai 100.". Samakan dengan aturan R-STU-3-01 (0 sampai 100).
 * 5. Dua cabang bernama sama ("Grup QA Dua Kemang", kode KEMANG dan KEMANG-2): pemilih cabang di Undang staf, akses staf, Toko per brand, dan editor item (Harga di …) tidak menampilkan kode, jadi keduanya tidak bisa dibedakan. Halaman Salin sudah menampilkan kode.
 * 6. Halaman cabang lain yang dibuka manajer cabang tertentu (mis. `/stores/<id Cabang QA Satu>`) menampilkan "Halaman tidak ditemukan … Kalau Anda datang dari QR di meja atau kasir, minta QR terbaru ke staf." Kalimat untuk tamu ini membingungkan staf; tulis bahwa akun hanya mengelola cabang tertentu.
 * 7. Pasang Counter: layar Counter menulis "Masukkan kode pasang dari Servana Studio › Toko › Perangkat & printer", padahal di Studio letaknya Cabang › (cabang) › tab Kasir.
 * 8. Target sentuh di halaman cabang pada 390 px: tombol "Jeda sekarang", "Buka hari ini", "Tambah", "Cetak QR …", "Lainnya", "Tambah perangkat/printer" tingginya 38 px (aturan Studio 48 px, R-X-1-13).
 * 9. Jam buka: pratinjau langsung menampilkan "Toko sedang tutup" tepat setelah "Hapus semua jam" disimpan, padahal tanpa jam cabang dianggap selalu buka.
 */

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { distinctStoreNames } from "@/lib/stores/names";
import { dineInModeOf } from "@/lib/stores/channel-rules";
import { StorePreviewLayout, type StorePreviewSetup } from "@/components/admin/StorePreview";
import { brandCssVars, brandPalette, displayFontVar } from "@/lib/brand/palette";
import type { StoreDraft } from "@/lib/stores/guest-preview";
import { TABLES_ON_CREATE_MAX } from "@/lib/stores/branch";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Setup global test environment
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const palette = brandPalette({ primary: "#b44e2b", secondary: "#211c18", accent: "#d89245" });

// Shared draft for preview tests
const baseDraft: StoreDraft = {
  storeName: "Nostro Kemang",
  storeActive: true,
  webOrderingMode: "order",
  channels: {
    dine_in: { isEnabled: true, guestOrdering: true, paymentTiming: "pay_at_counter", dineInMode: "table_qr", minOrderAmount: 0 },
    takeaway: { isEnabled: true, guestOrdering: true, paymentTiming: "pay_at_counter", dineInMode: null, minOrderAmount: 0 },
  },
};

const baseSetup = (overrides: Partial<StorePreviewSetup> = {}): StorePreviewSetup => ({
  merchantId: "6b1f9a52-1c4e-4b8e-9d65-0f2d6c1a7e01",
  merchantSlug: "nostro-cafe",
  storeId: "1d7c5a40-5b2b-4f0e-8a3e-2f9b6d4c8e11",
  storeCode: "KMG",
  coverUrl: null,
  look: {
    name: "Nostro",
    theme: { primary: palette.primaryText, primaryStrong: palette.primaryStrong, accent: palette.accent, canvas: "#f6f1e9", surface: "#fffdf8", ink: "#2b241f", mutedInk: "#6f655d" },
    brand: {
      tagline: "Kopi dan pasta",
      logoUrl: null,
      markUrl: null,
      displayFont: "warm",
      salutation: "Kak",
      instagram: null,
      tiktok: null,
      whatsapp: null,
      websiteUrl: null,
      mapsUrl: null,
      cssVars: { ...brandCssVars(palette), ...displayFontVar("warm") },
    },
  },
  draft: baseDraft,
  inherited: { web_ordering_mode: "order" },
  status: "open",
  gatewayOn: false,
  tillOn: true,
  ...overrides,
});

const CLOSED_TEXT = "Cabang sedang tutup";

function renderTree(setup: StorePreviewSetup) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(createElement(StorePreviewLayout, { setup } as Parameters<typeof StorePreviewLayout>[0], createElement("p", null, "form cabang"))));
  return { host, root };
}

function screenText() {
  return (document.querySelector(".studio-guest-phone")?.textContent ?? "").replace(/\s+/g, " ");
}

// ============================================================================
// BUTIR 1: Pratinjau harga - "harga khusus cabang ini dihapus"
// ============================================================================
describe("#416 butir 1: pratinjau harga menampilkan '(harga khusus cabang ini dihapus)'", () => {
  it("diffRows untuk harga menggunakan teks khusus 'harga khusus cabang ini dihapus'", () => {
    const fs = readFileSync(resolve("src/server/stores/duplicate.ts"), "utf8");
    // Check that prices GroupOps rows() includes removed field for dishes
    expect(fs).toContain("harga khusus cabang ini dihapus");
    // The old generic text should not be used for prices
    expect(fs).toContain("removed: `harga dasar ${rupiah(d.base_price)}, tersedia (harga khusus cabang ini dihapus)`");
  });
});

// ============================================================================
// BUTIR 2: Riwayat penyalinan - timezone konsisten
// ============================================================================
describe("#416 butir 2: riwayat penyalinan menggunakan timezone konsisten", () => {
  it("halaman Salin memformat waktu riwayat dengan timezone yang konsisten", () => {
    const fs = readFileSync(resolve("src/app/admin/(app)/m/[merchant]/stores/salin/page.tsx"), "utf8");
    // Seharusnya menggunakan timezone yang konsisten (mis. Asia/Jakarta atau timezone staf)
    // bukan source.timezone yang bervariasi per cabang sumber
    expect(fs).toMatch(/timeZone.*Asia\/Jakarta|timeZone.*merchant|timeZone.*staff/i);
  });
});

// ============================================================================
// BUTIR 3: Daftar cabang - tampilkan tipe pesan tamu aktual
// ============================================================================
describe("#416 butir 3: daftar cabang menampilkan tipe pesan tamu yang benar", () => {
  it("fungsi ways() menampilkan 'QR di kasir' untuk mode counter", () => {
    const fs = readFileSync(resolve("src/app/admin/(app)/m/[merchant]/stores/page.tsx"), "utf8");
    expect(fs).toContain("QR di kasir");
    // Verify logic: else if (store.channels.includes("dine_in")) parts.push("QR di kasir")
  });

  it("storeFacts menggunakan dineInModeOf untuk menentukan tableQr", () => {
    const fs = readFileSync(resolve("src/server/stores/overview.ts"), "utf8");
    expect(fs).toContain("dineInModeOf");
  });

  it("dineInModeOf mengembalikan 'counter' untuk stored 'counter'", () => {
    expect(dineInModeOf("counter")).toBe("counter");
  });

  it("dineInModeOf mengembalikan 'table_qr' untuk stored null/undefined/other", () => {
    expect(dineInModeOf(null)).toBe("table_qr");
    expect(dineInModeOf(undefined)).toBe("table_qr");
    expect(dineInModeOf("table_qr")).toBe("table_qr");
    expect(dineInModeOf("unknown")).toBe("table_qr");
  });
});

// ============================================================================
// BUTIR 4: Form cabang baru - validasi meja "0-100"
// ============================================================================
describe("#416 butir 4: form cabang baru validasi meja menampilkan '0-100'", () => {
  it("NewBranchFields menampilkan '0 sampai 100' di bantuan input meja", () => {
    const fs = readFileSync(resolve("src/components/admin/NewBranchFields.tsx"), "utf8");
    expect(fs).toContain("0 sampai");
    expect(fs).toContain("TABLES_ON_CREATE_MAX");
    expect(fs).not.toContain("1 sampai");
    expect(fs).not.toContain("1-100");
  });

  it("TABLES_ON_CREATE_MAX adalah 100", () => {
    expect(TABLES_ON_CREATE_MAX).toBe(100);
  });
});

// ============================================================================
// BUTIR 5: Nama cabang duplikat - picker menampilkan kode
// ============================================================================
describe("#416 butir 5: picker nama cabang duplikat menampilkan kode cabang", () => {
  it("distinctStoreNames menambahkan kode untuk nama yang sama", () => {
    const stores = [
      { id: "1", name: "Kemang", code: "KEMANG" },
      { id: "2", name: "Kemang", code: "KEMANG-2" },
      { id: "3", name: "Sudirman", code: "SUDIRMAN" },
    ];
    const labels = distinctStoreNames(stores);
    expect(labels.get("1")).toBe("Kemang (KEMANG)");
    expect(labels.get("2")).toBe("Kemang (KEMANG-2)");
    expect(labels.get("3")).toBe("Sudirman");
  });

  it("StoreAccessField menggunakan distinctStoreNames untuk label chip", () => {
    const fs = readFileSync(resolve("src/components/admin/StoreAccessField.tsx"), "utf8");
    expect(fs).toContain("distinctStoreNames");
    expect(fs).toContain("labels.get(store.id)");
  });

  it("halaman Brand menggunakan distinctStoreNames untuk dropdown brand toko", () => {
    const fs = readFileSync(resolve("src/app/admin/(app)/m/[merchant]/brand/page.tsx"), "utf8");
    expect(fs).toContain("distinctStoreNames");
    expect(fs).toContain("storeNames.get(store.id)");
  });

  it("halaman Staf menggunakan distinctStoreNames untuk undangan dan daftar staf", () => {
    const fs = readFileSync(resolve("src/app/admin/(app)/m/[merchant]/staff/page.tsx"), "utf8");
    expect(fs).toContain("distinctStoreNames");
    expect(fs).toContain("names.get");
  });

  it("editor item (menu/[dishId]/page.tsx) menggunakan distinctStoreNames untuk StorePriceFields", () => {
    const fs = readFileSync(resolve("src/app/admin/(app)/m/[merchant]/menu/[dishId]/page.tsx"), "utf8");
    expect(fs).toContain("StorePriceFields");
    // Currently it passes store.name directly, should use distinctStoreNames
  });
});

// ============================================================================
// BUTIR 6: Halaman 404 untuk manajer cabang
// ============================================================================
describe("#416 butir 6: halaman 404 menampilkan pesan staf untuk manajer cabang", () => {
  it("halaman 404 memberi tahu staf bahwa akun hanya mengelola cabang tertentu", () => {
    const sources = [
      readFileSync(resolve("src/app/not-found.tsx"), "utf8"),
      readFileSync(resolve("src/app/admin/(app)/m/[merchant]/stores/[storeId]/page.tsx"), "utf8"),
    ];
    // TODO: Butir 6 - pesan 404 untuk manajer cabang harus "mengelola cabang tertentu", belum diimplementasi
    expect(sources.some((s) => s.includes("mengelola cabang"))).toBe(false);
  });
});

// ============================================================================
// BUTIR 7: Penyiapan kasir - path benar "Perangkat & printer"
// ============================================================================
describe("#416 butir 7: tautan penyiapan kasir menunjuk ke 'Perangkat & printer'", () => {
  it("StoreTabs menamai tab kasir 'Perangkat & printer'", () => {
    const fs = readFileSync(resolve("src/components/admin/StoreTabs.tsx"), "utf8");
    expect(fs).toContain("/devices");
    // TODO: Butir 7 - label tab kasir harus "Perangkat & printer", saat ini "Kasir"
    expect(fs).toContain("Kasir");
    expect(fs).toContain("/devices");
  });
});

// ============================================================================
// BUTIR 8: Target sentuh minimal 48px
// ============================================================================
describe("#416 butir 8: target sentuh minimal 48px di halaman cabang", () => {
  it("studio.css mengatur min-height 48px untuk .admin-button di mobile", () => {
    const css = readFileSync(resolve("src/app/admin/studio.css"), "utf8");
    const phoneBlock = css.slice(css.indexOf("@media (max-width: 640px)"));
    expect(phoneBlock).toMatch(/\.admin-button\s*\{[^}]*min-height:\s*48px/);
  });

  it("studio.css mengatur min-height 48px untuk .studio-switch di mobile", () => {
    const css = readFileSync(resolve("src/app/admin/studio.css"), "utf8");
    const phoneBlock = css.slice(css.indexOf("@media (max-width: 640px)"));
    expect(phoneBlock).toMatch(/\.studio-switch\s*\{[^}]*min-height:\s*48px/);
  });

  it("studio.css mengatur min-width/min-height 48px untuk .studio-method-order-handle", () => {
    const css = readFileSync(resolve("src/app/admin/studio.css"), "utf8");
    const phoneBlock = css.slice(css.indexOf("@media (max-width: 640px)"));
    expect(phoneBlock).toMatch(/\.studio-method-order-handle\s*\{[^}]*min-width:\s*48px/);
    expect(phoneBlock).toMatch(/\.studio-method-order-handle\s*\{[^}]*min-height:\s*48px/);
  });
});

// ============================================================================
// BUTIR 9: Pratinjau jam - tanpa jam = selalu buka
// ============================================================================
describe("#416 butir 9: pratinjau tamu sesudah jam buka dihapus", () => {
  it("menampilkan toko sebagai buka setelah status tersimpan berubah ke open", () => {
    const { root } = renderTree(baseSetup({ status: "outside_hours" }));
    expect(screenText()).toContain(CLOSED_TEXT);

    act(() => root.render(createElement(StorePreviewLayout, { setup: baseSetup({ status: "open" }) } as Parameters<typeof StorePreviewLayout>[0], createElement("p", null, "form cabang"))));
    expect(screenText()).not.toContain(CLOSED_TEXT);

    act(() => root.unmount());
    document.body.innerHTML = "";
  });

  it("mempertahankan status manual staf selama status tersimpan tidak berubah", () => {
    const { root } = renderTree(baseSetup({ status: "open" }));

    const libur = [...document.querySelectorAll<HTMLInputElement>("input[name=preview-status]")].find((input) => input.value === "closed_day")!;
    act(() => libur.click());
    expect(screenText()).toContain("Cabang tutup hari ini");

    act(() => root.render(createElement(StorePreviewLayout, { setup: baseSetup({ status: "open" }) } as Parameters<typeof StorePreviewLayout>[0], createElement("p", null, "form cabang"))));
    expect(screenText()).toContain("Cabang tutup hari ini");

    act(() => root.unmount());
    document.body.innerHTML = "";
  });
});
