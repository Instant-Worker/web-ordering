// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { motionDuration } from "@/lib/motion";
import { QUEUE_PAGE_MS, QUEUE_POLL_MS, QUEUE_STALE_MS, type QueueEntry } from "@/lib/ordering/queue";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { QueueDisplay } = await import("@/components/ordering/QueueDisplay");

const e = (label: string, column: "preparing" | "ready", over: Partial<QueueEntry> = {}): QueueEntry => ({ label, kind: "buzzer", column, taken: false, ...over });
const START = new Date("2026-11-06T05:00:00Z");

describe("QueueDisplay (ORD2-13b)", () => {
  let root: Root;
  let host: HTMLElement;
  let answer: { entries: QueueEntry[]; at: string } | "down";

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    answer = { entries: [], at: START.toISOString() };
    vi.stubGlobal("fetch", async () => (answer === "down" ? Promise.reject(new Error("offline")) : { ok: true, json: async () => answer }));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const show = (initial: QueueEntry[]) =>
    act(() => root.render(createElement(QueueDisplay, { dataUrl: "/order/x/antrean/y/data", initial, initialAt: START.toISOString(), timeZone: "Asia/Jakarta" })));
  const poll = (entries: QueueEntry[]) =>
    act(async () => {
      answer = { entries, at: new Date(Date.now() + QUEUE_POLL_MS).toISOString() };
      await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS);
    });
  const cards = (column: string) => [...host.querySelectorAll(`[data-column="${column}"] li`)];

  it("shows the small hour under a shared code and says it in the name", () => {
    show([e("A012", "preparing", { kind: "code", time: "23:10" }), e("A012", "preparing", { kind: "code", time: "02:40" })]);
    expect(cards("preparing").map((li) => li.textContent)).toEqual(["KodeA01223:10", "KodeA01202:40"]);
    expect(cards("preparing")[0].querySelector("strong")?.getAttribute("aria-label")).toBe("Kode A012, pukul 23:10");
  });

  it("stops asking and says how to pair when the server answers 401 (revoked or re-keyed in Studio), and keeps no number on screen", async () => {
    let asked = 0;
    vi.stubGlobal("fetch", async () => {
      asked += 1;
      return { ok: false, status: 401, json: async () => ({}) };
    });
    show([e("27", "ready")]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS * 3);
    });
    expect(host.textContent).toContain("Pasang layar ini dengan kode dari Studio");
    expect(host.textContent).not.toContain("27");
    expect(asked).toBe(1);
  });

  it("draws two named columns of numbers, with the code labelled only for an order without a number", () => {
    show([e("27", "preparing"), e("A012", "preparing", { kind: "code" }), e("5", "ready")]);
    expect(host.querySelector("#queue-preparing")?.textContent).toBe("Sedang disiapkan");
    expect(host.querySelector("#queue-ready")?.textContent).toBe("Siap diambil");
    expect(cards("preparing").map((li) => li.textContent)).toEqual(["27", "KodeA012"]);
    expect(cards("ready").map((li) => li.textContent)).toEqual(["5"]);
    expect(host.querySelector('strong[aria-label="Buzzer 27"]')).not.toBeNull();
  });

  it("does not flash what is already there, flashes a number that turns ready for the pulse duration, and announces it politely", async () => {
    show([e("27", "preparing")]);
    await poll([e("27", "preparing")]);
    expect(host.querySelector("[data-new]")).toBeNull();
    await poll([e("27", "ready")]);
    expect(cards("ready")[0].hasAttribute("data-new")).toBe(true);
    const live = host.querySelector('[role="status"]')!;
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(live.textContent).toBe("Buzzer 27 siap diambil");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(motionDuration.pulse - 1);
    });
    expect(host.querySelector("[data-new]")).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2);
    });
    expect(host.querySelector("[data-new]")).toBeNull();
  });

  it("says Menyambung ulang with the time of the last data when the answers stop, and recovers", async () => {
    show([]);
    expect(host.textContent).toContain("Diperbarui otomatis");
    answer = "down";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUEUE_STALE_MS + 2000);
    });
    expect(host.textContent).toContain("Menyambung ulang");
    expect(host.textContent).toContain("Data terakhir pukul 12.00");
    await poll([]);
    expect(host.textContent).toContain("Diperbarui otomatis");
  });

  it("never says toko or store to the guest", () => {
    show([e("27", "preparing")]);
    expect(host.textContent).not.toMatch(/toko|store/i);
  });

  it("turns pages instead of growing when a column has more numbers than fit, and says which page (#919)", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(220);
    vi.stubGlobal("getComputedStyle", () => ({ gridTemplateColumns: "100px 100px 100px", rowGap: "10px" }));
    const many = Array.from({ length: 14 }, (_, i) => e(String(i + 1), "preparing"));
    answer = { entries: [...many, e("90", "ready")], at: START.toISOString() };
    show(answer.entries);
    expect(cards("preparing").map((li) => li.textContent)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(host.querySelector('[data-column="preparing"] .queue-col__page')?.textContent).toBe("Halaman 1 dari 3");
    expect(host.querySelector('[data-column="ready"] .queue-col__page')).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUEUE_PAGE_MS);
    });
    expect(cards("preparing").map((li) => li.textContent)).toEqual(["7", "8", "9", "10", "11", "12"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUEUE_PAGE_MS);
    });
    expect(cards("preparing").map((li) => li.textContent)).toEqual(["13", "14"]);
    vi.restoreAllMocks();
  });

  it("is silent until staff tap the sound button, then chimes once for a number that turns ready, and goes quiet again when switched off", async () => {
    let notes = 0;
    class FakeAudio {
      state = "suspended";
      currentTime = 0;
      destination = {};
      resume = async () => void (this.state = "running");
      close = async () => {};
      createOscillator = () => ({ type: "", frequency: { value: 0 }, connect: () => {}, disconnect: () => {}, onended: null, start: () => void (notes += 1), stop: () => {} });
      createGain = () => ({ gain: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} }, connect: () => {}, disconnect: () => {} });
    }
    vi.stubGlobal("AudioContext", FakeAudio);
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudio;
    show([e("27", "preparing")]);
    const button = host.querySelector<HTMLButtonElement>(".queue-screen__sound")!;
    expect(button.getAttribute("aria-pressed")).toBe("false");
    await poll([e("27", "ready")]);
    expect(notes).toBe(0);
    await act(async () => button.click());
    expect(button.getAttribute("aria-pressed")).toBe("true");
    const tapNotes = notes;
    await poll([e("27", "ready"), e("28", "ready")]);
    expect(notes).toBeGreaterThan(tapNotes);
    await act(async () => button.click());
    const after = notes;
    await poll([e("27", "ready"), e("28", "ready"), e("29", "ready")]);
    expect(notes).toBe(after);
  });
});
