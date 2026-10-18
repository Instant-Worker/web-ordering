import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { changeLines, chunks, doneStatus } = await import("@/lib/stores/store-copy");
const { StorePriceFields } = await import("@/components/admin/StorePriceFields");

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

  it("shows a refused undo as failed, not as a green check (review of #214)", () => {
    expect(doneStatus("copied", undefined)).toBe("copied");
    expect(doneStatus("copied", { ok: true })).toBe("unchanged");
    expect(doneStatus("copied", { ok: false })).toBe("failed");
  });

  it("sends more targets than one call takes in runs", () => {
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunks([], 25)).toEqual([]);
  });
});

// Render cases moved here from #215 when it closed as superseded by #188, adapted to main's
// StorePriceFields: the form a "Salin ke cabang" target's prices are then edited in.
describe("price per store for all ways to order at once (#160, #188)", () => {
  const STORE = "11111111-1111-4111-8111-111111111111";
  const row = (channel: string, price: number | null, isAvailable = true) => ({
    channel,
    label: channel === "dine_in" ? "Makan di tempat" : "Bawa pulang",
    price,
    isAvailable,
  });
  const render = (rows: ReturnType<typeof row>[], can = true) =>
    renderToStaticMarkup(createElement(StorePriceFields, { storeId: STORE, storeName: "Indy Bintaro", basePrice: 30000, showPrice: true, rows, canPrice: can, canAvailability: can }));

  it("shows one price for a store whose channels agree, and still sends a row per channel", () => {
    const html = render([row("dine_in", 32000), row("takeaway", 32000)]);
    expect(html).toContain(`name="mode:${STORE}" value="all"`);
    expect(html).toContain('aria-label="Harga di Indy Bintaro"');
    expect(html.match(/name="row"/g)).toHaveLength(2);
    expect(html).toContain(">Atur per cara pesan<");
    expect(html).toContain('placeholder="30000"');
  });

  it("opens one row per channel when the channels differ", () => {
    const html = render([row("dine_in", 32000), row("takeaway", null, false)]);
    expect(html).toContain(`name="mode:${STORE}" value="channel"`);
    expect(html).toContain('aria-label="Harga Bawa pulang di Indy Bintaro"');
    expect(html).toContain("berbeda per cara pesan");
  });

  it("keeps the stored values, read-only, for staff who may not change them", () => {
    const html = render([row("dine_in", 32000), row("takeaway", 32000)], false);
    expect(html).toContain(`name="price:${STORE}" value="32000"`);
    expect(html).toContain("readOnly");
    expect(html).toContain(`name="available:${STORE}" value="on"`);
    expect(html).not.toContain("Atur per cara pesan");
  });
});
