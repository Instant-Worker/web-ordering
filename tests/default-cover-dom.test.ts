// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { DefaultCover } from "@/components/ordering/DefaultCover";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("DefaultCover (ORD2-15c)", () => {
  it("draws the store cover and the banner as decoration, with the brand accent and no text", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => root.render(createElement("div", null, createElement(DefaultCover, { kind: "cover" }), createElement(DefaultCover, { kind: "banner" }))));
    const [cover, banner] = [...host.querySelectorAll("svg")];
    expect(cover.getAttribute("viewBox")).toBe("0 0 1600 600");
    expect(banner.getAttribute("viewBox")).toBe("0 0 1200 600");
    for (const svg of [cover, banner]) {
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      expect(svg.querySelector("text")).toBeNull();
      expect(svg.innerHTML).toContain("var(--art-accent)");
    }
    // Two on one page keep their own gradient ids.
    expect(cover.querySelector("linearGradient")?.id).not.toBe(banner.querySelector("linearGradient")?.id);
    act(() => root.unmount());
  });
});
