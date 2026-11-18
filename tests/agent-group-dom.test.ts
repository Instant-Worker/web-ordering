// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentGallery } from "@/components/admin/agent/AgentGallery";
import { AgentPanel } from "@/components/admin/AgentPanel";
import { GROUPS_KEY } from "@/lib/agent/groups";
import { PERSONA_CARDS, type CardId } from "@/lib/agent/persona-cards";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/* Groups (AGT-12): a group is drawn from this browser's list, and one question reaches every member. */
const ALL: CardId[] = PERSONA_CARDS.map((c) => c.id);

let root: Root | null = null;
// happy-dom in this setup has no storage: a plain map is enough for a list of groups.
const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    },
  });
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const stream = (lines: string[]) =>
  new Response(new ReadableStream({ start(c) { for (const l of lines) c.enqueue(new TextEncoder().encode(l)); c.close(); } }), { status: 200 });
const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

async function render(allowed: CardId[] = ALL) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(Fragment, null, createElement(AgentGallery, { slug: "a", allowed }), createElement(AgentPanel, { slug: "a", allowed }))));
}

const ask = async (text: string) => {
  const input = document.getElementById("agent-q") as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { set.call(input, text); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => document.querySelector(".agent-comp")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await tick();
};

describe("AgentGallery groups", () => {
  it("says there is no group yet, and offers the button that makes one", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [] })));
    await render();
    expect(document.querySelector(".agent-groups")?.textContent).toContain("Belum ada grup");
    expect(document.querySelector(".agent-group-new")?.textContent).toContain("Buat grup");
  });

  it("draws a saved group with its members and hides one whose members this login may not ask", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [] })));
    window.localStorage.setItem(
      GROUPS_KEY,
      JSON.stringify([
        { id: "g1", name: "Pagi", personas: ["keuangan", "pajak"] },
        { id: "g2", name: "Rahasia", personas: ["crm", "owner"] },
      ]),
    );
    await render(["keuangan", "pajak"]);
    const groups = [...document.querySelectorAll(".agent-group")];
    expect(groups).toHaveLength(1);
    expect(groups[0].textContent).toContain("Pagi");
    expect(groups[0].textContent).toContain("Kira · Pita");
  });

  it("opens the panel on the group and sends one question to every member", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      String(url).endsWith("/agent/group")
        ? stream([
            `${JSON.stringify({ type: "status", persona: "keuangan" })}\n`,
            `${JSON.stringify({ type: "status", persona: "pajak" })}\n`,
            `${JSON.stringify({ type: "text", text: "Omzet naik.", persona: "keuangan" })}\n`,
            `${JSON.stringify({ type: "done", persona: "keuangan" })}\n`,
            `${JSON.stringify({ type: "text", text: "PB1 tercatat.", persona: "pajak" })}\n`,
            `${JSON.stringify({ type: "done", persona: "pajak" })}\n`,
          ])
        : Response.json({ items: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    window.localStorage.setItem(GROUPS_KEY, JSON.stringify([{ id: "g1", name: "Pagi", personas: ["keuangan", "pajak"] }]));
    await render();
    await act(async () => (document.querySelector(".agent-group .agent-card-button") as HTMLButtonElement).click());
    expect(document.querySelector(".agent-head h2")?.textContent).toBe("Pagi");
    await ask("Bagaimana hari ini?");
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/agent/group"));
    expect(call).toBeTruthy();
    expect(JSON.parse(String((call as unknown as [string, { body: string }])[1].body))).toMatchObject({ personas: ["keuangan", "pajak"], question: "Bagaimana hari ini?" });
    const who = [...document.querySelectorAll(".agent-bub-who")].map((n) => n.textContent);
    expect(who).toEqual(["Kira", "Pita"]);
    expect(document.body.textContent).toContain("Omzet naik.");
    expect(document.body.textContent).toContain("PB1 tercatat.");
  });

  it("leaves the group and goes back to one agent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [] })));
    window.localStorage.setItem(GROUPS_KEY, JSON.stringify([{ id: "g1", name: "Pagi", personas: ["keuangan", "pajak"] }]));
    await render();
    await act(async () => (document.querySelector(".agent-group .agent-card-button") as HTMLButtonElement).click());
    const leave = [...document.querySelectorAll(".agent-who button")].find((b) => b.textContent === "Keluar grup") as HTMLButtonElement;
    await act(async () => leave.click());
    expect(document.querySelector(".agent-head h2")?.textContent).toBe("Keuangan");
    expect(document.querySelector(".agent-who .agent-chip[aria-pressed='true']")?.textContent).toBe("Keuangan");
  });
});
