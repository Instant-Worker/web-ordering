// @vitest-environment happy-dom
import { createElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_OPEN_EVENT } from "@/lib/agent/persona-cards";
import { AgentGallery } from "@/components/admin/agent/AgentGallery";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/* The Agen page (AGT-11): eight cards, search, three tabs, and a card that opens the floating panel on its agent. */
describe("the agent gallery", () => {
  let root: Root | undefined;
  let host: HTMLElement | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    vi.unstubAllGlobals();
  });
  const render = (props: { allowed: string[]; off?: string }) => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(AgentGallery, { slug: "kedai", allowed: props.allowed as never, off: props.off })));
    return host;
  };
  const names = (h: HTMLElement) => [...h.querySelectorAll(".agent-card h3")].map((n) => n.textContent);

  it("shows the eight cards and opens the panel on the agent that was clicked", () => {
    const h = render({ allowed: ["keuangan", "pajak"] });
    expect(names(h)).toEqual(["Kira", "Pita", "Dika", "Kasa", "Rumi", "Orin", "Mula", "Otomatis"]);
    const open = vi.fn();
    window.addEventListener(AGENT_OPEN_EVENT, (e) => open((e as CustomEvent).detail));
    act(() => h.querySelector<HTMLButtonElement>(".agent-card button")!.click());
    expect(open).toHaveBeenCalledWith({ persona: "keuangan" });
  });

  it("disables the agents this login may not ask, and keeps Otomatis on", () => {
    const h = render({ allowed: ["keuangan"] });
    const state = (name: string) => [...h.querySelectorAll<HTMLElement>(".agent-card")].find((c) => c.querySelector("h3")?.textContent === name)!;
    expect(state("Kira").querySelector("button")!.disabled).toBe(false);
    expect(state("Pita").querySelector("button")!.disabled).toBe(true);
    expect(state("Pita").textContent).toContain("Nonaktif");
    expect(state("Otomatis").querySelector("button")!.disabled).toBe(false);
  });

  it("disables every card and says why when an admin switched the agent off", () => {
    const h = render({ allowed: ["keuangan"], off: "Agen dimatikan oleh admin toko." });
    expect(h.querySelector(".agent-banner")?.textContent).toContain("dimatikan");
    expect([...h.querySelectorAll<HTMLButtonElement>(".agent-card button")].every((b) => b.disabled)).toBe(true);
  });

  it("filters by search and by tab, and shows Segera for the connections", () => {
    const h = render({ allowed: ["keuangan"] });
    const input = h.querySelector<HTMLInputElement>(".agent-search input")!;
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, "pajak");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(names(h)).toEqual(["Pita"]);
    act(() => [...h.querySelectorAll<HTMLButtonElement>("[role=tab]")].find((t) => t.textContent === "Koneksi")!.click());
    expect(h.textContent).toContain("Telegram");
    expect(h.textContent).toContain("Segera");
    expect(h.querySelectorAll<HTMLButtonElement>(".agent-connection button")[0].disabled).toBe(true);
  });
});
