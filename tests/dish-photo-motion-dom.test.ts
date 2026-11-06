// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuItem } from "@/types/ordering";

/*
 * Animated dish photos have no pause button (ORD2-12b, owner 2026-11-05), so each one starts as its still
 * frame, moves only while on screen, and goes back to the still by itself (WCAG 2.2.2): after 3 loops or
 * 5 seconds, whichever comes first. A guest who asks for reduced motion or Save-Data never sees it move.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("img", Object.fromEntries(Object.entries(props).filter(([key]) => !["fill", "priority", "unoptimized"].includes(key)))),
}));

const version = vi.hoisted(() => ({ value: "classic" as "classic" | "v2" }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useUiVersion: () => version.value }));

const { PreviewArtwork, MAX_ACTIVE_ANIMATIONS, stillAfterMs } = await import("@/components/ordering/PreviewArtwork");
const { motionDuration, motionV2 } = await import("@/lib/motion");

type Watcher = { callback: IntersectionObserverCallback; target: Element };
const watchers: Watcher[] = [];
const state = { reduced: false, saveData: false };

/** Tells every watcher of `target` how much of it is on screen. */
function showing(target: Element, ratio: number) {
  act(() => {
    for (const watcher of watchers.filter((item) => item.target === target)) {
      watcher.callback([{ isIntersecting: ratio > 0, intersectionRatio: ratio, target } as IntersectionObserverEntry], {} as IntersectionObserver);
    }
  });
}

function item(durationMs?: number): MenuItem {
  return {
    imageSrc: "/still.webp",
    animatedImageSrc: "/clip.webp",
    imageAlt: "Es Kopi",
    imageSource: "MERCHANT",
    images: [{ still: "/still.webp", animated: "/clip.webp", durationMs, alt: "Es Kopi" }],
  } as MenuItem;
}

describe("animated dish photo", () => {
  let root: Root;
  let host: HTMLElement;

  const clips = () => [...host.querySelectorAll<HTMLImageElement>("img.preview-artwork__motion")];
  const artworks = () => [...host.querySelectorAll<HTMLElement>(".preview-artwork")];
  function render(...durations: (number | undefined)[]) {
    act(() => root.render(createElement("div", null, ...durations.map((duration, index) => createElement(PreviewArtwork, { key: index, menuItem: item(duration), variant: "hero", playAnimation: true })))));
    act(() => void vi.advanceTimersByTime(20));
  }
  /** On screen, fetched, and loaded: the clip is moving. */
  function play(index = 0) {
    showing(artworks()[index], 1);
    act(() => void vi.advanceTimersByTime(20));
    const clip = clips().at(-1)!;
    act(() => void clip.dispatchEvent(new Event("load")));
    return clip;
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
    watchers.length = 0;
    version.value = "classic";
    state.reduced = false;
    state.saveData = false;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private callback: IntersectionObserverCallback) {}
        observe(target: Element) {
          watchers.push({ callback: this.callback, target });
        }
        disconnect() {
          for (const watcher of watchers.filter((item) => item.callback === this.callback)) watchers.splice(watchers.indexOf(watcher), 1);
        }
      },
    );
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: state.reduced && query.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
    Object.defineProperty(navigator, "connection", { configurable: true, get: () => ({ saveData: state.saveData }) });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("starts as the still frame and fetches no clip until the photo is on screen", () => {
    render(1000);
    expect(host.querySelector("img")?.getAttribute("src")).toBe("/still.webp");
    expect(clips()).toHaveLength(0);
    showing(artworks()[0], 0.2);
    act(() => void vi.advanceTimersByTime(20));
    expect(clips()).toHaveLength(0);
  });

  it("shows the clip once it is on screen and loaded, hidden until then", () => {
    render(1000);
    showing(artworks()[0], 1);
    act(() => void vi.advanceTimersByTime(20));
    expect(clips()[0].getAttribute("data-shown")).toBe("false");
    act(() => void clips()[0].dispatchEvent(new Event("load")));
    expect(clips()[0].getAttribute("data-shown")).toBe("true");
    // The still stays underneath and is the only image a screen reader is told about.
    expect(host.querySelector("img")?.getAttribute("alt")).toBe("Es Kopi");
    expect(clips()[0].getAttribute("alt")).toBe("");
  });

  it("goes back to the still after 3 loops, crossfading over the motion token", () => {
    render(1000);
    const clip = play();
    act(() => void vi.advanceTimersByTime(2999));
    expect(clip.getAttribute("data-shown")).toBe("true");
    act(() => void vi.advanceTimersByTime(1));
    expect(clips()[0].getAttribute("data-shown")).toBe("false");
    expect(clips()).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(motionDuration.emphasis));
    expect(clips()).toHaveLength(0);
    // It does not start over while it stays on screen.
    act(() => void vi.advanceTimersByTime(20_000));
    expect(clips()).toHaveLength(0);
  });

  it("crossfades back over the shared-photo token (420 ms) on UI v2, and 320 ms in classic", () => {
    expect(motionV2.shared).toBe(420);
    version.value = "v2";
    render(1000);
    play();
    for (const step of [3000, motionDuration.emphasis]) act(() => void vi.advanceTimersByTime(step));
    expect(clips()).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(motionV2.shared - motionDuration.emphasis));
    expect(clips()).toHaveLength(0);
  });

  it("stops at 5 seconds for a long loop, and for a file stored without its length", () => {
    expect(stillAfterMs(1600)).toBe(4800);
    expect(stillAfterMs(1700)).toBe(5000);
    expect(stillAfterMs(4000)).toBe(5000);
    expect(stillAfterMs(undefined)).toBe(5000);
    expect(stillAfterMs(0)).toBe(5000);
    render(undefined);
    play();
    act(() => void vi.advanceTimersByTime(4999));
    expect(clips()[0].getAttribute("data-shown")).toBe("true");
    act(() => void vi.advanceTimersByTime(1));
    expect(clips()[0].getAttribute("data-shown")).toBe("false");
  });

  it("plays again when the photo leaves the screen and comes back", () => {
    render(1000);
    play();
    showing(artworks()[0], 0);
    expect(clips()).toHaveLength(0);
    play();
    expect(clips()[0].getAttribute("data-shown")).toBe("true");
  });

  it("never plays for a guest who asks for reduced motion", () => {
    state.reduced = true;
    render(1000);
    showing(artworks()[0], 1);
    act(() => void vi.advanceTimersByTime(20));
    expect(clips()).toHaveLength(0);
  });

  it("never plays on Save-Data", () => {
    state.saveData = true;
    render(1000);
    showing(artworks()[0], 1);
    act(() => void vi.advanceTimersByTime(20));
    expect(clips()).toHaveLength(0);
  });

  it("stops when the tab is hidden and does not restart on coming back", () => {
    render(1000);
    play();
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(clips()).toHaveLength(0);
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    act(() => void vi.advanceTimersByTime(20));
    expect(clips()).toHaveLength(0);
  });

  it("falls back to the still when the clip cannot load", () => {
    render(1000);
    showing(artworks()[0], 1);
    act(() => void vi.advanceTimersByTime(20));
    act(() => void clips()[0].dispatchEvent(new Event("error")));
    expect(clips()).toHaveLength(0);
    expect(host.querySelector("img")?.getAttribute("src")).toBe("/still.webp");
  });

  it("moves at most two photos at once; a third waits as a still until one is done", () => {
    expect(MAX_ACTIVE_ANIMATIONS).toBe(2);
    render(1000, 1000, 1000);
    for (const index of [0, 1, 2]) showing(artworks()[index], 1);
    act(() => void vi.advanceTimersByTime(20));
    expect(clips()).toHaveLength(2);
    for (const clip of clips()) act(() => void clip.dispatchEvent(new Event("load")));
    // The first two finish their 3 loops and fade; the third takes a free place.
    for (const step of [3000, motionDuration.emphasis, 20, 20]) act(() => void vi.advanceTimersByTime(step));
    expect(artworks()[2].querySelectorAll("img.preview-artwork__motion")).toHaveLength(1);
    expect(artworks()[0].querySelectorAll("img.preview-artwork__motion")).toHaveLength(0);
  });

  it("lets the photo of an opened sheet take a place from a card behind it", () => {
    render(1000, 1000);
    for (const index of [0, 1]) showing(artworks()[index], 1);
    act(() => void vi.advanceTimersByTime(20));
    expect(clips()).toHaveLength(2);
    act(() =>
      root.render(
        createElement(
          "div",
          null,
          createElement(PreviewArtwork, { key: 0, menuItem: item(1000), variant: "feature", playAnimation: true }),
          createElement(PreviewArtwork, { key: 1, menuItem: item(1000), variant: "feature", playAnimation: true }),
          createElement(PreviewArtwork, { key: 2, menuItem: item(1000), variant: "hero", playAnimation: true }),
        ),
      ),
    );
    showing(artworks()[2], 1);
    act(() => void vi.advanceTimersByTime(20));
    act(() => void vi.advanceTimersByTime(20));
    expect(artworks()[2].querySelectorAll("img.preview-artwork__motion")).toHaveLength(1);
    expect(clips()).toHaveLength(2);
  });

  it("does not animate when the caller does not ask for it", () => {
    act(() => root.render(createElement(PreviewArtwork, { menuItem: item(1000), variant: "hero" })));
    showing(artworks()[0] ?? host, 1);
    act(() => void vi.advanceTimersByTime(20));
    expect(clips()).toHaveLength(0);
  });
});
