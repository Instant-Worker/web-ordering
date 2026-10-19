import { describe, expect, it } from "vitest";
import { mergeGroupEdit, parseGroupSeen } from "@/lib/menu/group-edit";

const loaded = { name: "Saus QA", nameEn: null, minSelect: 1, maxSelect: 1 };

// #449, R-STU-5-10: two tabs on one shared group; the second one no longer says "Tersimpan" over a loss.
describe("mergeGroupEdit", () => {
  it("refuses a field both tabs changed to different values, naming what is saved now", () => {
    const saved = { ...loaded, name: "Saus QA X" };
    expect(mergeGroupEdit(saved, { ...loaded, name: "Saus QA Y" }, loaded)).toEqual({
      ok: false,
      error: "Nama grup baru saja diubah di tempat lain menjadi “Saus QA X”. Muat ulang halaman, lalu ubah lagi kalau masih perlu.",
    });
  });

  it("keeps the other tab's change in a field this tab did not touch", () => {
    const saved = { ...loaded, name: "Saus QA X" };
    expect(mergeGroupEdit(saved, { ...loaded, minSelect: 0 }, loaded)).toEqual({ ok: true, values: { ...saved, minSelect: 0 } });
  });

  it("takes a repeat of a save this tab already made, before its page refreshed", () => {
    const saved = { ...loaded, name: "Saus QA Y" };
    expect(mergeGroupEdit(saved, { ...loaded, name: "Saus QA Y", maxSelect: 2 }, loaded)).toEqual({ ok: true, values: { ...saved, maxSelect: 2 } });
  });

  it("takes the edit as it is without a seen field, and keeps the English name when the form leaves it out", () => {
    expect(mergeGroupEdit({ ...loaded, nameEn: "Sauce" }, { name: "Saus", minSelect: 0, maxSelect: 1 }, undefined)).toEqual({
      ok: true,
      values: { name: "Saus", nameEn: "Sauce", minSelect: 0, maxSelect: 1 },
    });
  });

  it("reads only a well-formed seen field", () => {
    expect(parseGroupSeen(JSON.stringify(loaded))).toEqual(loaded);
    expect(parseGroupSeen("{")).toBeUndefined();
    expect(parseGroupSeen(JSON.stringify({ name: "x" }))).toBeUndefined();
    expect(parseGroupSeen(null)).toBeUndefined();
  });
});
