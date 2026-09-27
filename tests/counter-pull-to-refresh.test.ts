import { describe, expect, it } from "vitest";
import { scrolledAbove } from "@/components/counter/usePullToRefresh";

/** A stand-in for an element: its scroll offset, whether it scrolls, and its parent. */
function node(scrollTop: number, scrolls: boolean, parentElement: Element | null = null) {
  return { scrollTop, scrolls, parentElement } as unknown as Element & { scrolls: boolean };
}
const isScroller = (el: Element) => (el as Element & { scrolls: boolean }).scrolls;

describe("pull to refresh", () => {
  it("lets a scrolled-down menu scroll back up instead of reading the drag as a pull", () => {
    const screen = node(0, true);
    const grid = node(320, true, screen);
    const card = node(0, false, grid);
    expect(scrolledAbove(card, screen, isScroller)).toBe(true);
  });

  it("pulls when every scroller under the finger is at the top", () => {
    const screen = node(0, true);
    const grid = node(0, true, screen);
    const card = node(0, false, grid);
    expect(scrolledAbove(card, screen, isScroller)).toBe(false);
  });

  it("does not pull when the screen itself is scrolled down", () => {
    const screen = node(40, true);
    expect(scrolledAbove(node(0, false, screen), screen, isScroller)).toBe(true);
  });

  it("ignores an offset on something that does not scroll, and anything outside the screen", () => {
    const outside = node(500, true);
    const screen = node(0, true, outside);
    const clipped = node(12, false, screen);
    expect(scrolledAbove(node(0, false, clipped), screen, isScroller)).toBe(false);
  });
});
