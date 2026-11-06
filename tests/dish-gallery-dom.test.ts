// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import type { MenuItem } from "@/types/ordering";

/* The swipeable dish gallery of UI v2 (ORD2-12b): page indicator, keyboard, states, and no play or pause button. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ reduced: false }));
vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("img", Object.fromEntries(Object.entries(props).filter(([key]) => !["fill", "priority", "unoptimized"].includes(key)))),
}));
vi.mock("@/components/ordering/OrderProvider", async () => {
  const { getOrderingCopy: copyOf } = await import("@/lib/ordering/copy");
  return { useOrder: () => ({ copy: copyOf("id") }) };
});

const { DishGallery } = await import("@/components/ordering/DishGallery");
const copy = getOrderingCopy("id");

function dish(count: number): MenuItem {
  const images = Array.from({ length: count }, (_, i) => ({ still: `/p${i + 1}.webp`, alt: `Foto ${i + 1}` }));
  return { name: "Nasi Goreng", imageSrc: "/p1.webp", imageAlt: "Nasi Goreng", imageSource: "MERCHANT", images } as MenuItem;
}

describe("dish gallery", () => {
  let root: Root;
  let host: HTMLElement;
  const track = () => host.querySelector<HTMLElement>(".dish-gallery__track")!;
  const render = (count: number) => act(() => root.render(createElement(DishGallery, { item: dish(count) })));

  beforeEach(() => {
    state.reduced = false;
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: state.reduced && query.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("shows one photo plainly: no indicator, no stop for the keyboard, no announcement", () => {
    render(1);
    expect(host.querySelector(".dish-gallery__dots")).toBeNull();
    expect(track().hasAttribute("tabindex")).toBe(false);
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.querySelectorAll(".dish-gallery__slide")).toHaveLength(1);
  });

  it("names the gallery and every slide, shows one dot per photo, and has no play or pause button", () => {
    render(3);
    expect(host.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe(copy.galleryLabel("Nasi Goreng"));
    expect([...host.querySelectorAll(".dish-gallery__slide")].map((slide) => slide.getAttribute("aria-label"))).toEqual(["Foto 1 dari 3", "Foto 2 dari 3", "Foto 3 dari 3"]);
    expect(host.querySelectorAll(".dish-gallery__dot")).toHaveLength(3);
    expect(host.querySelectorAll(".dish-gallery__dot--active")).toHaveLength(1);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Foto 1 dari 3");
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  it("follows the swipe: the indicator and the announcement move with the visible slide", () => {
    render(3);
    Object.defineProperty(track(), "clientWidth", { configurable: true, value: 390 });
    track().scrollLeft = 780;
    act(() => void track().dispatchEvent(new Event("scroll")));
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Foto 3 dari 3");
    expect(host.querySelectorAll(".dish-gallery__dot")[2].className).toContain("--active");
  });

  it("moves with the arrow keys, Home and End, and stays within the photos", () => {
    render(3);
    const node = track();
    Object.defineProperty(node, "clientWidth", { configurable: true, value: 390 });
    const scrollTo = vi.fn();
    node.scrollTo = scrollTo;
    expect(node.getAttribute("tabindex")).toBe("0");
    act(() => void node.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 390, behavior: "smooth" });
    act(() => void node.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })));
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 780, behavior: "smooth" });
    act(() => void node.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: "smooth" });
    state.reduced = true;
    act(() => void node.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })));
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: "auto" });
  });

  it("shows a loading shimmer until the photo is in, then clears it", () => {
    render(2);
    const slide = host.querySelector<HTMLElement>(".dish-gallery__slide")!;
    expect(slide.getAttribute("data-loading")).toBe("true");
    act(() => void slide.querySelector("img")!.dispatchEvent(new Event("load")));
    expect(slide.getAttribute("data-loading")).toBe("false");
  });

  it("shows the default dish picture for a photo that cannot load, and leaves the others", () => {
    render(2);
    const slides = host.querySelectorAll<HTMLElement>(".dish-gallery__slide");
    act(() => void slides[0].querySelector("img")!.dispatchEvent(new Event("error")));
    expect(slides[0].querySelector("img")).toBeNull();
    expect(slides[0].querySelector('svg[data-default-art="dish"]')?.getAttribute("aria-label")).toBe(copy.sampleImage);
    expect(slides[0].getAttribute("data-loading")).toBe("false");
    expect(slides[1].querySelector("img")!.getAttribute("src")).toBe("/p2.webp");
    expect(slides[1].querySelector("svg")).toBeNull();
  });
});

describe("dish photo pause button removed", () => {
  const read = (path: string) => readFileSync(path, "utf8");

  it("leaves no GIF pause control, copy, event or style behind, and keeps the banner's own", () => {
    expect(read("src/components/ordering/MenuExperience.tsx")).not.toMatch(/motion-toggle|motion_toggled|pauseMotion|playMotion|CirclePause/);
    expect(read("src/lib/ordering/copy.ts")).not.toMatch(/pauseMotion|playMotion/);
    expect(read("src/lib/telemetry/events.ts")).not.toContain("order.motion_toggled");
    expect(read("src/app/globals.css")).not.toContain(".motion-toggle");
    expect(read("src/components/ordering/BannerCarousel.tsx")).toMatch(/pauseBanners/);
  });
});
