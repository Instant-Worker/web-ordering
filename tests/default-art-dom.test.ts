// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuItem } from "@/types/ordering";

/* ORD2-15a: a dish with no photo, or a photo that fails to load, shows the default picture. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("img", Object.fromEntries(Object.entries(props).filter(([key]) => !["fill", "priority", "unoptimized"].includes(key)))),
}));
const { PreviewArtwork } = await import("@/components/ordering/PreviewArtwork");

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
});
