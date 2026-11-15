// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentPanel, cellText, csvHref, parseLines } from "@/components/admin/AgentPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/* The agent panel (AGT-01): the stream reader, the CSV address, and the panel rendered with a fake stream. */
const TABLE = {
  id: "sales:2026-11-01:2026-11-07",
  title: "Penjualan per hari",
  range: { from: "2026-11-01", to: "2026-11-07" },
  columns: [
    { key: "date", label: "Tanggal", type: "date" },
    { key: "net", label: "Penjualan bersih", type: "rupiah" },
  ],
  rows: [{ date: "2026-11-01", net: 12500000 }],
  totals: { date: "Total", net: 12500000 },
  sourceHref: "/admin/m/a/sales",
};

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const stream = (lines: string[]) =>
  new Response(new ReadableStream({ start(c) { for (const l of lines) c.enqueue(new TextEncoder().encode(l)); c.close(); } }), { status: 200 });
const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

describe("parseLines", () => {
  it("holds a half line until the rest arrives and skips a broken one", () => {
    const first = parseLines('{"type":"status"}\n{"type":"te');
    expect(first.events).toEqual([{ type: "status" }]);
    const second = parseLines(`${first.rest}xt","text":"Halo."}\nnot json\n`);
    expect(second.events).toEqual([{ type: "text", text: "Halo." }]);
    expect(second.rest).toBe("");
  });
});

describe("cellText", () => {
  it("writes a negative amount as -Rp2.000, a count with dots and a date in words", () => {
    expect(cellText({ key: "a", label: "A", type: "rupiah" }, -2000)).toBe("-Rp2.000");
    expect(cellText({ key: "a", label: "A", type: "rupiah" }, 1250000)).toBe("Rp1.250.000");
    expect(cellText({ key: "a", label: "A", type: "date" }, "2026-11-05")).toMatch(/5 Nov/);
  });
});

describe("csvHref", () => {
  it("builds the address from the range of a sales table and the date of a daily one, and none for another", () => {
    expect(csvHref("a", TABLE as never)).toBe("/admin/m/a/agent/export?table=sales&from=2026-11-01&to=2026-11-07");
    expect(csvHref("a", { ...TABLE, id: "daily:2026-11-05" } as never)).toBe("/admin/m/a/agent/export?table=daily&date=2026-11-05");
    expect(csvHref("a", { ...TABLE, id: "pnl:2026-11-01:2026-11-07" } as never)).toBe("/admin/m/a/agent/export?table=pnl&from=2026-11-01&to=2026-11-07");
    expect(csvHref("a", { ...TABLE, id: "other:x" } as never)).toBeNull();
  });
});

describe("AgentPanel", () => {
  async function open(allowed?: string[]) {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(createElement(AgentPanel, { slug: "a", allowed })));
    await act(async () => (document.querySelector(".agent-launch") as HTMLButtonElement).click());
  }
  const ask = async (text: string) => {
    const input = document.getElementById("agent-q") as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { set.call(input, text); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await tick();
  };

  it("draws the table with its figures formatted, a CSV link, and the sentences", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => stream([`${JSON.stringify({ type: "status" })}\n`, `${JSON.stringify({ type: "table", table: TABLE })}\n`, `${JSON.stringify({ type: "text", text: "Omzet Rp12.500.000." })}\n`, `${JSON.stringify({ type: "done" })}\n`])));
    await open();
    await ask("Penjualan 7 hari");
    const text = document.body.textContent ?? "";
    expect(text).toContain("Rp12.500.000");
    expect(text).toContain("Omzet Rp12.500.000.");
    expect(document.querySelector<HTMLAnchorElement>(".agent-table a[download]")?.getAttribute("href")).toContain("table=sales");
    expect(document.querySelector(".agent-thinking")).toBeNull();
  });

  it("asks at once, on the chosen assistant, when the event says send (a tapped Beranda suggestion)", async () => {
    const fetchMock = vi.fn(async (...args: [string, RequestInit?]) => (String(args[0]).includes("/agent/run") ? stream([`${JSON.stringify({ type: "text", text: "Siap." })}\n`, `${JSON.stringify({ type: "done" })}\n`]) : Response.json({ items: [] })));
    vi.stubGlobal("fetch", fetchMock);
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(createElement(AgentPanel, { slug: "a" })));
    await act(async () => void window.dispatchEvent(new CustomEvent("servana:agent-open", { detail: { persona: "auto", question: "Penjualan 7 hari", send: true } })));
    await tick();
    const run = fetchMock.mock.calls.find((c) => String(c[0]).includes("/agent/run"));
    expect(run).toBeTruthy();
    expect(JSON.parse(String(run![1]?.body))).toMatchObject({ persona: "auto", question: "Penjualan 7 hari" });
    expect(document.body.textContent).toContain("Siap.");
  });

  it("keeps the launch button's name and links the open panel to the Agen page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [] })));
    await open();
    expect(document.querySelector(".agent-launch")?.textContent).toContain("Tanya asisten");
    expect(document.querySelector("a[aria-label='Buka halaman Agen']")?.getAttribute("href")).toBe("/admin/m/a/agent");
  });

  it("offers only the assistants the staff member may ask", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [] })));
    await open(["keuangan", "pajak"]);
    const names = [...document.querySelectorAll(".agent-who .agent-chip")].map((c) => c.textContent);
    expect(names).toEqual(["Otomatis", "Keuangan", "Pajak"]);
  });

  it("says in words that the quota is used up, and offers no table", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Kuota pertanyaan bulan ini sudah habis." }, { status: 429 })));
    await open();
    await ask("x");
    expect(document.querySelector("[role=alert]")?.textContent).toContain("Kuota");
    expect(document.querySelector(".agent-table")).toBeNull();
  });

  it("shows the error event of a stream that failed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => stream([`${JSON.stringify({ type: "error", error: "Asisten belum bisa menjawab." })}\n`])));
    await open();
    await ask("x");
    expect(document.querySelector("[role=alert]")?.textContent).toBe("Asisten belum bisa menjawab.");
  });

  it("asks Pajak when the person picks it, and builds the CSV address of a PB1 table", async () => {
    const fetchMock = vi.fn(async () => stream([`${JSON.stringify({ type: "done" })}\n`]));
    vi.stubGlobal("fetch", fetchMock);
    await open();
    await act(async () => (Array.from(document.querySelectorAll<HTMLButtonElement>(".agent-who button")).find((b) => b.textContent === "Pajak")!).click());
    expect(document.querySelector(".agent-who button[aria-pressed=true]")?.textContent).toBe("Pajak");
    await ask("Rekap PB1");
    const call = (fetchMock.mock.calls as unknown as [string, { body?: string }][]).find((c) => c[1]?.body)!;
    expect(JSON.parse(call[1].body!)).toMatchObject({ persona: "pajak", question: "Rekap PB1" });
    expect(csvHref("a", { ...TABLE, id: "pb1:2026-11-01:2026-11-07" } as never)).toBe("/admin/m/a/agent/export?table=pb1&from=2026-11-01&to=2026-11-07");
  });

  it("draws an estimate as an ESTIMASI card with its method, and the empty text follows the persona", async () => {
    const est = { ...TABLE, id: "pb1proj:2026-11-01:2026-11-11", estimate: { method: "Rata-rata hari selesai." } };
    vi.stubGlobal("fetch", vi.fn(async () => stream([`${JSON.stringify({ type: "table", table: est })}\n`, `${JSON.stringify({ type: "done" })}\n`])));
    await open();
    expect(document.querySelector(".agent-empty")?.textContent).toContain("laporan Studio");
    await act(async () => (Array.from(document.querySelectorAll<HTMLButtonElement>(".agent-who button")).find((b) => b.textContent === "Pajak")!).click());
    expect(document.querySelector(".agent-empty")?.textContent).toContain("konsultan pajak");
    await ask("Proyeksi PB1");
    expect(document.querySelector(".agent-est-badge")?.textContent).toBe("ESTIMASI");
    expect(document.querySelector(".agent-est")?.textContent).toContain("Rata-rata hari selesai.");
    expect(csvHref("a", est as never)).toBeNull();
  });

  it("draws the estimate card of the first day of the month with no rows and still names its method", async () => {
    const est = { ...TABLE, rows: [], totals: undefined, id: "pb1proj:2026-12-01:2026-12-01", estimate: { method: "Belum ada hari selesai." } };
    vi.stubGlobal("fetch", vi.fn(async () => stream([`${JSON.stringify({ type: "table", table: est })}\n`, `${JSON.stringify({ type: "done" })}\n`])));
    await open();
    await ask("Proyeksi PB1");
    expect(document.querySelector(".agent-est-badge")?.textContent).toBe("ESTIMASI");
    expect(document.querySelectorAll(".agent-est tbody tr")).toHaveLength(0);
    expect(document.querySelector(".agent-est")?.textContent).toContain("Belum ada hari selesai.");
  });

  it("tells how much of the pool is used, and when it is nearly out", async () => {
    const pool = (persona: string, percent: number, state: string, remaining: number) => ({ persona, quota: 1000, used: 1000 - remaining, remaining, percent, state, resetsOn: "2026-12-01" });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (String(url).endsWith("/quota") ? Response.json({ items: [pool("keuangan", 62, "ok", 380), pool("pajak", 100, "out", 0)] }) : stream([]))));
    await open();
    await tick();
    expect(document.querySelector(".agent-pool")?.textContent).toContain("Kuota Keuangan: 620 dari 1000 pertanyaan");
    expect(document.querySelector(".agent-pool .agent-sr")?.textContent).toContain("sisa 380");
    await act(async () => (Array.from(document.querySelectorAll<HTMLButtonElement>(".agent-who button")).find((b) => b.textContent === "Pajak")!).click());
    expect(document.querySelector(".agent-pool")?.getAttribute("data-state")).toBe("out");
  });

  it("lists what is remembered and forgets it on request, clearing the screen", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: { method?: string }) => {
      if (init?.method === "DELETE") return Response.json({ removed: 2 });
      if (String(_url).endsWith("/memory")) return Response.json({ items: [{ persona: "keuangan", question: "penjualan kemarin?" }] });
      return stream([`${JSON.stringify({ type: "text", text: "Halo." })}\n`, `${JSON.stringify({ type: "done" })}\n`]);
    });
    vi.stubGlobal("fetch", fetchMock);
    await open();
    await ask("x");
    expect(document.body.textContent).toContain("Halo.");
    const link = (name: string) => Array.from(document.querySelectorAll<HTMLButtonElement>(".agent-link")).find((b) => b.textContent === name)!;
    await act(async () => link("Yang diingat asisten").click());
    expect(document.querySelector(".agent-mem-list")?.textContent).toContain("penjualan kemarin?");
    await act(async () => link("Lupakan percakapan").click());
    await tick();
    expect(document.querySelector(".agent-turn")).toBeNull();
    expect(document.querySelector("[role=status]")?.textContent).toBe("Percakapan dilupakan.");
    expect(document.querySelector(".agent-mem-list")?.textContent).toContain("Tidak ada yang diingat");
    expect(fetchMock.mock.calls.some((c) => (c as unknown as [string, { method?: string }])[1]?.method === "DELETE")).toBe(true);
  });

  it("names the input and the log for a screen reader", async () => {
    await open();
    expect(document.querySelector("label[for=agent-q]")?.textContent).toContain("Pertanyaan");
    expect(document.querySelector("[role=log]")?.getAttribute("aria-label")).toBeTruthy();
    expect(document.querySelector("[aria-label='Tutup asisten']")).not.toBeNull();
  });
});

describe("the launcher on a phone", () => {
  it("sits above the Studio bottom bar, so Cabang, Uang and Lainnya stay reachable (QA T1)", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync("src/components/admin/agent-panel.css", "utf8");
    const launch = css.match(/\.agent-launch \{[^}]*\}/)![0];
    expect(launch).toMatch(/bottom: calc\(var\(--studio-tabbar-h, 0px\) \+ 16px\)/);
    expect(css).toMatch(/margin: 0 16px calc\(var\(--studio-tabbar-h, 0px\) \+ 88px\) 0/);
  });
});
