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

// #561: a row the copy removes says what that means for the branch. Removing "tidak dijual" means the
// branch starts selling the item, not that something is deleted.
describe("Salin dari: a removed row", () => {
  it("uses the row's own words when it has them, and the fallback otherwise", async () => {
    const { diffRows } = await import("@/server/stores/duplicate");
    const before = [
      { key: "not-sold:kopi", label: "Kopi QA", value: "tidak dijual di cabang ini", fallback: "dijual", removed: "mulai dijual, Tersedia" },
      { key: "dish:roti:dine_in", label: "Roti (makan di tempat)", value: "Rp35.000, tersedia", fallback: "harga dasar Rp32.000, tersedia" },
    ];
    const result = diffRows(before, []);
    expect(result.after).toEqual(["Kopi QA: mulai dijual, Tersedia", "Roti (makan di tempat): harga dasar Rp32.000, tersedia (aturan khusus cabang ini dihapus)"]);
    expect(result.after.join("\n")).not.toMatch(/dijual \(dihapus/);
  });
});

// #552: what Salin dari keeps is a price or a Habis, so the count no longer says "harga khusus".
describe("Salin dari: the kept count", () => {
  it("says dipertahankan on the result and in the history", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["src/components/admin/StoreCopyPush.tsx", "src/app/admin/(app)/m/[merchant]/stores/salin/page.tsx"]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/harga khusus tetap/);
      expect(source, file).toMatch(/\} dipertahankan` : ""/);
    }
  });
});
