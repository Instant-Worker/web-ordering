import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toggleOption } from "@/lib/ordering/customization";
import {
  childMode,
  deepestLevel,
  firstShortfall,
  initialOf,
  optionLayout,
  optionsAlong,
  pickedBelow,
  stepOfGroup,
  stepPosition,
} from "@/lib/ordering/customization-v2";
import type { ModifierGroup, ModifierOption } from "@/types/ordering";

/* ORD2-12d: what the v2 customization sheet works out before it draws. The server stays the judge of every rule. */

const option = (id: string, extra: Partial<ModifierOption> = {}): ModifierOption => ({ id, name: id, priceDeltaRupiah: 0, ...extra });
const group = (id: string, min: number, max: number, modifierOptions: ModifierOption[]): ModifierGroup => ({ id, name: id, helperText: "", minSelections: min, maxSelections: max, modifierOptions });

/** Lauk > Potongan > Sambal > Pedas > Extra: five levels, one option each at the deep ones. */
const extra = group("extra", 0, 1, [option("keju")]);
const pedas = group("pedas", 1, 1, [option("l1", { modifierGroups: [extra] }), option("l2")]);
const sambal = group("sambal", 1, 1, [option("matah", { modifierGroups: [pedas] })]);
const potongan = group("potongan", 1, 1, [option("paha", { modifierGroups: [sambal] })]);
const lauk = group("lauk", 1, 1, [option("ayam", { modifierGroups: [potongan] }), option("tempe")]);

describe("how a group's options are drawn", () => {
  it("draws tiles when every option has a photo, rows with a photo slot when some do, plain rows when none", () => {
    const photo = (id: string) => option(id, { images: [`/${id}.webp`] });
    expect(optionLayout(group("g", 0, 1, [photo("a"), photo("b")]))).toBe("tiles");
    expect(optionLayout(group("g", 0, 1, [photo("a"), option("b")]))).toBe("rows-photo");
    expect(optionLayout(group("g", 0, 1, [option("a"), option("b")]))).toBe("rows");
  });

  it("stands in the first letter, in capitals, for a missing photo", () => {
    expect(initialOf("  es kopi")).toBe("E");
    expect(initialOf("Ékstra")).toBe("É");
    expect(initialOf("😀 Mie")).toBe("😀");
    expect(initialOf("   ")).toBe("?");
  });
});

describe("where the groups under a picked option go", () => {
  it("folds level 2, draws level 3 inline and opens level 4 and deeper as steps", () => {
    expect([2, 3, 4, 5].map(childMode)).toEqual(["fold", "inline", "step", "step"]);
  });

  it("finds the deepest level and the options along a path", () => {
    expect(deepestLevel([])).toBe(0);
    expect(deepestLevel([group("g", 0, 1, [option("a")])])).toBe(1);
    expect(deepestLevel([lauk])).toBe(5);
    expect(optionsAlong([lauk], ["ayam", "paha"])?.map((o) => o.id)).toEqual(["ayam", "paha"]);
    expect(optionsAlong([lauk], ["ayam", "hilang"])).toBeNull();
    expect(optionsAlong([lauk], [])).toEqual([]);
  });

  it("counts the sheet as step 1 and follows the deepest level below the option a step opens", () => {
    const [ayam, paha, matah, l1] = optionsAlong([lauk], ["ayam", "paha", "matah", "l1"])!;
    expect(ayam.id).toBe("ayam");
    expect(paha.id).toBe("paha");
    // Level 4 groups (Pedas) are step 2 of 3 because Extra sits at level 5; Extra's step is 3 of 3.
    expect(stepPosition(matah, 3)).toEqual({ n: 2, of: 3 });
    expect(stepPosition(l1, 4)).toEqual({ n: 3, of: 3 });
    // Nothing deeper than level 4 below this option: 2 of 2.
    expect(stepPosition(option("x", { modifierGroups: [group("g", 0, 1, [option("y")])] }), 3)).toEqual({ n: 2, of: 2 });
  });

  it("draws a group in the step of its own path from level 4, and on the sheet before", () => {
    expect(stepOfGroup([])).toEqual([]);
    expect(stepOfGroup(["ayam"])).toEqual([]);
    expect(stepOfGroup(["ayam", "paha"])).toEqual([]);
    expect(stepOfGroup(["ayam", "paha", "matah"])).toEqual(["ayam", "paha", "matah"]);
    expect(stepOfGroup(["ayam", "paha", "matah", "l1"])).toEqual(["ayam", "paha", "matah", "l1"]);
  });
});

describe("what the add button still waits for", () => {
  const topping = group("topping", 3, 4, [option("a", { maxQty: 3 }), option("b"), option("c")]);

  it("names the first group short of its minimum, with how many more it needs, counting units", () => {
    expect(firstShortfall([topping], {})).toMatchObject({ key: "topping", need: 3 });
    expect(firstShortfall([topping], { topping: ["a", "a"] })).toMatchObject({ need: 1 });
    expect(firstShortfall([topping], { topping: ["a", "a", "a"] })).toBeNull();
  });

  it("looks only at groups the guest can see, deepest last, and can start inside a step", () => {
    expect(firstShortfall([lauk], {})).toMatchObject({ key: "lauk", need: 1 });
    const picks = { lauk: ["ayam"], "ayam/potongan": ["paha"], "ayam/paha/sambal": ["matah"] };
    expect(firstShortfall([lauk], picks)).toMatchObject({ key: "ayam/paha/matah/pedas", need: 1, path: ["ayam", "paha", "matah"] });
    expect(firstShortfall(optionsAlong([lauk], ["ayam", "paha", "matah"])![2].modifierGroups!, picks, ["ayam", "paha", "matah"])).toMatchObject({ key: "ayam/paha/matah/pedas" });
    // Picking nothing under tempe leaves nothing for pedas to ask.
    expect(firstShortfall([lauk], { lauk: ["tempe"] })).toBeNull();
  });
});

describe("the names shown on a step row", () => {
  it("lists what is picked right under the option, with a count for an option taken more than once", () => {
    const side = group("side", 0, 3, [option("kerupuk"), option("acar")]);
    const parent = option("matah", { modifierGroups: [side, pedas] });
    expect(pickedBelow(parent, {}, ["ayam"])).toEqual([]);
    expect(pickedBelow(parent, { "ayam/matah/side": ["kerupuk", "kerupuk", "acar"], "ayam/matah/pedas": ["l2"] }, ["ayam"])).toEqual(["2× kerupuk", "acar", "l2"]);
  });
});

describe("tapping the picked option of an optional one-pick group", () => {
  const saus = group("saus", 0, 1, [option("s1"), option("s2")]);
  const wajib = group("wajib", 1, 1, [option("w1"), option("w2")]);

  it("clears it on v2 and never clears a required group", () => {
    expect(toggleOption({ saus: ["s1"] }, [], saus, "s1", true)).toEqual({ saus: [] });
    expect(toggleOption({ saus: ["s1"] }, [], saus, "s2", true)).toEqual({ saus: ["s2"] });
    expect(toggleOption({ wajib: ["w1"] }, [], wajib, "w1", true)).toEqual({ wajib: ["w1"] });
  });

  it("clears the picks below it, and classic keeps the radio as it was", () => {
    const parent = group("lauk", 0, 1, [option("ayam", { modifierGroups: [potongan] })]);
    expect(toggleOption({ lauk: ["ayam"], "ayam/potongan": ["paha"], "ayam/paha/sambal": ["matah"] }, [], parent, "ayam", true)).toEqual({ lauk: [] });
    expect(toggleOption({ saus: ["s1"] }, [], saus, "s1")).toEqual({ saus: ["s1"] });
  });
});

describe("the v2 stylesheet", () => {
  it("scopes every rule to a merchant on v2, so the classic sheet cannot change", () => {
    const css = readFileSync(join(__dirname, "../src/app/customization-v2.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = css.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
    const selectors = [...rules.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap(([, list]) => list.split(",").map((selector) => selector.trim()));
    expect(selectors.length).toBeGreaterThan(40);
    expect(selectors.filter((selector) => !selector.startsWith('.tenant-canvas[data-order-ui="v2"] '))).toEqual([]);
  });
});
