// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResultMessage, useBringIntoView, useBringIntoViewOnRise } from "@/app/admin/(app)/m/[merchant]/crm/_ui/ResultMessage";

/*
 * #646: one shared way for a CRM form's in-page result to reach the screen (nearest edge, no smooth
 * scroll), used by every form that shows one.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
const original = Element.prototype.scrollIntoView;
const scrolled = vi.fn();
afterEach(() => {
  Element.prototype.scrollIntoView = original;
  scrolled.mockReset();
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const mount = async (element: ReactElement) => {
  Element.prototype.scrollIntoView = scrolled;
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(element));
  return { host, rerender: (next: ReactElement) => act(async () => root!.render(next)) };
};

function Line({ text }: { text: string }) {
  const ref = useBringIntoView<HTMLParagraphElement>(text);
  return createElement("p", { ref, role: "status" }, text);
}

function Card({ text }: { text: string }) {
  const ref = useBringIntoView<HTMLElement>(text);
  const onRise = useBringIntoViewOnRise(ref);
  return createElement("section", { ref, onAnimationEnd: onRise }, createElement("span", { className: "inner" }, text));
}

const animationEnd = (target: Element, animationName: string) =>
  act(async () => {
    target.dispatchEvent(Object.assign(new Event("animationend", { bubbles: true }), { animationName }));
  });

describe("ResultMessage", () => {
  it("brings a failure into view as it appears, at the nearest edge", async () => {
    const { host } = await mount(createElement(ResultMessage, { className: "admin-error", role: "alert" }, "Gagal menyimpan."));
    expect(host.querySelector("p")?.getAttribute("role")).toBe("alert");
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
  });
});

describe("useBringIntoView", () => {
  it("does not scroll for what is on the page already, nor for an empty line", async () => {
    const { rerender } = await mount(createElement(Line, { text: "Tersimpan otomatis" }));
    expect(scrolled).not.toHaveBeenCalled();
    await rerender(createElement(Line, { text: "" }));
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("scrolls when the line gets a new message", async () => {
    const { rerender } = await mount(createElement(Line, { text: "" }));
    await rerender(createElement(Line, { text: "Gagal mengirim." }));
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
  });
});

describe("useBringIntoViewOnRise", () => {
  it("asks again when the card's own crm-rise ends, not for another animation inside it", async () => {
    const { host } = await mount(createElement(Card, { text: "Hadiah tersimpan" }));
    const calls = scrolled.mock.calls.length;
    await animationEnd(host.querySelector("section")!, "spin");
    expect(scrolled.mock.calls.length).toBe(calls);
    await animationEnd(host.querySelector(".inner")!, "crm-rise");
    expect(scrolled.mock.calls.length).toBe(calls);
    await animationEnd(host.querySelector("section")!, "crm-rise");
    expect(scrolled.mock.calls.length).toBe(calls + 1);
  });
});
