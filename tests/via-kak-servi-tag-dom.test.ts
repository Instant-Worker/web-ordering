// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";

const { ViaKakServiTag } = await import("@/components/counter/OrdersScreen");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/* ROB-10: the label is text, shown only for orders made through Kak Servi, and absent from an older server's rows. */
describe("the Dari Kak Servi tag", () => {
  const render = (order: { viaKakServi?: boolean }) => {
    const host = document.createElement("div");
    act(() => createRoot(host).render(createElement(ViaKakServiTag, { order })));
    return host;
  };

  it("reads Dari Kak Servi for a marked order and explains it on hover", () => {
    const tag = render({ viaKakServi: true }).querySelector(".c-via-tag");
    expect(tag?.textContent).toBe("Dari Kak Servi");
    expect(tag?.getAttribute("title")).toBe("Tamu memesan lewat chat Kak Servi.");
  });

  it("shows nothing for an unmarked order or an older server's row", () => {
    expect(render({ viaKakServi: false }).innerHTML).toBe("");
    expect(render({}).innerHTML).toBe("");
  });
});
