import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { changeLines, chunks } = await import("@/lib/stores/store-copy");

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
