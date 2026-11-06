// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ART_KINDS, OPTION_ART_KINDS } from "@/lib/menu/art-kind";
import type { MenuItem } from "@/types/ordering";

/* ORD2-15a/15b: a dish with no photo, or a photo that fails to load, shows the default picture of its category's kind. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("img", Object.fromEntries(Object.entries(props).filter(([key]) => !["fill", "priority", "unoptimized"].includes(key)))),
}));
const { PreviewArtwork } = await import("@/components/ordering/PreviewArtwork");
const { DefaultArt } = await import("@/components/ordering/DefaultArt");

const dish = (extra: Partial<MenuItem>) => ({ name: "Es Kopi", imageSrc: "", imageAlt: "Es Kopi", imageSource: "MERCHANT", hasDishPhoto: false, ...extra }) as MenuItem;

describe("default dish picture", () => {
  let root: Root;
  let host: HTMLElement;
  const render = (menuItem: MenuItem, variant: "row" | "hero" = "row") =>
    act(() => root.render(createElement(PreviewArtwork, { menuItem, variant, sampleLabel: "Gambar contoh" })));

  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("shows the default, decorative on a card, when the dish has no photo", () => {
    render(dish({}));
    expect(host.querySelector("img")).toBeNull();
    const art = host.querySelector("svg")!;
    expect(art.getAttribute("data-default-art")).toBe("dish");
    expect(art.getAttribute("aria-hidden")).toBe("true");
  });

  it("names the default on a hero", () => {
    render(dish({}), "hero");
    expect(host.querySelector("svg")!.getAttribute("aria-label")).toBe("Gambar contoh");
  });

  it("shows a valid photo as it is", () => {
    render(dish({ hasDishPhoto: true, imageSrc: "/es-kopi.webp" }));
    expect(host.querySelector("img")!.getAttribute("src")).toBe("/es-kopi.webp");
    expect(host.querySelector("svg")).toBeNull();
  });

  it("swaps to the default when the photo fails to load", () => {
    render(dish({ hasDishPhoto: true, imageSrc: "/rusak.webp" }));
    act(() => void host.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector('svg[data-default-art="dish"]')).not.toBeNull();
  });
  it("draws the picture of the category's kind, a different one for each kind", () => {
    const shapes = new Map<string, string>();
    for (const kind of ART_KINDS) {
      render(dish({ artKind: kind }));
      const art = host.querySelector("svg")!;
      expect(art.getAttribute("data-art-kind")).toBe(kind);
      shapes.set(kind, art.querySelector("g")!.innerHTML);
    }
    expect(new Set(shapes.values()).size).toBe(ART_KINDS.length);
  });

  it("draws the plain picture for a dish whose category picked no kind", () => {
    render(dish({}));
    expect(host.querySelector("svg")!.getAttribute("data-art-kind")).toBe("umum");
  });

  it("keeps the brand accent and carries no text or image file", () => {
    for (const kind of ART_KINDS) {
      render(dish({ artKind: kind }));
      const art = host.querySelector("svg")!;
      expect(art.innerHTML).toContain("var(--art-accent)");
      expect(art.querySelector("text, image, metadata, script")).toBeNull();
    }
  });
});

describe("default option picture", () => {
  let root: Root;
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("draws a different small picture for each option kind, decorative", () => {
    const shapes = new Set<string>();
    for (const art of OPTION_ART_KINDS) {
      act(() => root.render(createElement(DefaultArt, { kind: "option", art })));
      const svg = host.querySelector("svg")!;
      expect(svg.getAttribute("viewBox")).toBe("0 0 96 96");
      expect(svg.getAttribute("data-art-kind")).toBe(art);
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      expect(svg.querySelector("text, image, metadata")).toBeNull();
      shapes.add(svg.querySelector("g")!.innerHTML);
    }
    expect(shapes.size).toBe(OPTION_ART_KINDS.length);
  });
});
