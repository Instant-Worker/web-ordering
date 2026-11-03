// @vitest-environment happy-dom
/**
 * Kasus uji #416 butir 9: pratinjau tamu tetap "Toko sedang tutup" sesudah jam buka dihapus dan disimpan.
 *
 * Tanpa jam buka, cabang dianggap selalu buka (`openState` di `src/server/stores/hours.ts`). Setelah
 * "Hapus semua jam" disimpan, halaman cabang mengirim status baru ke pratinjau, tetapi `PreviewLayout`
 * menyimpannya di `useState` yang hanya dibaca sekali saat dipasang (`StorePreview.tsx`), jadi pratinjau
 * terus menulis "Cabang sedang tutup" untuk cabang yang sudah dianggap buka.
 *
 * Yang dikunci: pratinjau mengikuti status tersimpan yang baru, dan pilihan status manual staf tidak
 * ditimpa selama status tersimpan tidak berubah.
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { StorePreviewLayout, type StorePreviewSetup } from "@/components/admin/StorePreview";
import { brandCssVars, brandPalette, displayFontVar } from "@/lib/brand/palette";
import type { StoreDraft } from "@/lib/stores/guest-preview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const palette = brandPalette({ primary: "#b44e2b", secondary: "#211c18", accent: "#d89245" });

const draft: StoreDraft = {
  storeName: "Nostro Kemang",
  storeActive: true,
  webOrderingMode: "order",
  channels: {
    dine_in: { isEnabled: true, guestOrdering: true, paymentTiming: "pay_at_counter", dineInMode: "table_qr", minOrderAmount: 0 },
    takeaway: { isEnabled: true, guestOrdering: true, paymentTiming: "pay_at_counter", dineInMode: null, minOrderAmount: 0 },
  },
};

const setup = (status: StorePreviewSetup["status"]): StorePreviewSetup => ({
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
  draft,
  inherited: { web_ordering_mode: "order" },
  status,
  gatewayOn: false,
  tillOn: true,
});

const CLOSED = "Cabang sedang tutup";

/** A wrapper component, so the layout's `children` stays a child and not a prop. */
const Tree = ({ status }: { status: StorePreviewSetup["status"] }) =>
  createElement(StorePreviewLayout, { setup: setup(status) } as Parameters<typeof StorePreviewLayout>[0], createElement("p", null, "form cabang"));

const screen = () => (document.querySelector(".studio-guest-phone")?.textContent ?? "").replace(/\s+/g, " ");

describe("#416 butir 9: pratinjau tamu sesudah jam buka dihapus", () => {
  it("shows the store as open once the saved status says open, not the status it opened with", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(Tree, { status: "outside_hours" })));
    expect(screen(), screen()).toContain(CLOSED);

    // "Hapus semua jam" disimpan: the page sends the store's new state, open because it has no hours.
    act(() => root.render(createElement(Tree, { status: "open" })));
    expect(screen(), screen()).not.toContain(CLOSED);

    act(() => root.unmount());
    document.body.innerHTML = "";
  });

  it("keeps a status the staff picked by hand while the saved status stays the same", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(Tree, { status: "open" })));

    const libur = [...document.querySelectorAll<HTMLInputElement>("input[name=preview-status]")].find((input) => input.value === "closed_day")!;
    act(() => libur.click());
    expect(screen(), screen()).toContain("Cabang tutup hari ini");

    // The page re-renders with the same saved status: the hand-picked one must stay.
    act(() => root.render(createElement(Tree, { status: "open" })));
    expect(screen(), screen()).toContain("Cabang tutup hari ini");

    act(() => root.unmount());
    document.body.innerHTML = "";
  });
});
