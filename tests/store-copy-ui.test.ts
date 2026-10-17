import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/app/admin/cabang.css", () => ({}));
const { changeLines, chunks } = await import("@/lib/stores/store-copy");
const { StorePriceRows } = await import("@/components/admin/StorePriceRows");

describe("Salin ke cabang: what the check step shows (#160)", () => {
  it("shows each changed row as its name, the value now and after, and drops rows that stay the same", () => {
    expect(
      changeLines(
        ["Ice Americano (makan di tempat): Rp30.000, tersedia", "Senin: 08.00–22.00", "3 lainnya tetap sama"],
        ["Ice Americano (makan di tempat): Rp32.000, tersedia", "Senin: 07.00–22.00", "3 lainnya tetap sama"],
      ),
    ).toEqual([
      { label: "Ice Americano (makan di tempat)", from: "Rp30.000, tersedia", to: "Rp32.000, tersedia" },
      { label: "Senin", from: "08.00–22.00", to: "07.00–22.00" },
    ]);
  });

  it("keeps the whole line when before and after do not share a name", () => {
    expect(changeLines(["Belum ada jam buka"], ["Senin: 08.00–22.00"])).toEqual([{ label: "", from: "Belum ada jam buka", to: "Senin: 08.00–22.00" }]);
  });

  it("sends more targets than one call takes in runs", () => {
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunks([], 25)).toEqual([]);
  });
});

describe("price per store for all channels at once (#160)", () => {
  const store = (channel: string, price: number | null, isAvailable = true) => ({
    storeId: "11111111-1111-4111-8111-111111111111",
    storeName: "Indy Bintaro",
    channel,
    channelLabel: channel === "dine_in" ? "Makan di tempat" : "Bawa pulang",
    price,
    isAvailable,
  });
  const render = (rows: ReturnType<typeof store>[], can = true) =>
    renderToStaticMarkup(
      createElement(StorePriceRows, { rows, basePrice: 30000, showPrice: true, canPrice: can, canAvailability: can, action: async () => ({}) }),
    );

  it("shows one price for a store whose channels agree, and still sends a row per channel", () => {
    const html = render([store("dine_in", 32000), store("takeaway", 32000)]);
    expect(html).toContain('aria-pressed="true">Sama untuk semua cara pesan');
    expect(html).toContain('aria-label="Harga di Indy Bintaro"');
    expect(html.match(/name="row"/g)).toHaveLength(2);
    expect(html).toContain('name="price:11111111-1111-4111-8111-111111111111:takeaway" value="32000"');
    expect(html.match(/name="available:/g)).toHaveLength(2);
    expect(html).toContain('placeholder="Harga dasar 30.000"');
  });

  it("opens one row per channel when the channels differ", () => {
    const html = render([store("dine_in", 32000), store("takeaway", null, false)]);
    expect(html).toContain('aria-pressed="true">Atur per cara pesan');
    expect(html).toContain('aria-label="Harga Bawa pulang di Indy Bintaro"');
  });

  it("sends each channel's own values when the staff member may not change them", () => {
    const html = render([store("dine_in", 32000), store("takeaway", 32000, false)].map((r) => ({ ...r, isAvailable: true })), false);
    expect(html).toContain('name="price:11111111-1111-4111-8111-111111111111:dine_in" value="32000"');
    expect(html).toContain("readOnly");
  });
});
