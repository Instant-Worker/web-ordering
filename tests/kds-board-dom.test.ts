// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KdsBoard, type AdvanceResult, type BoardState, type BoardTicket } from "@/components/kds/KdsBoard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date("2026-11-08T12:00:00+07:00");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const item = (status: string) => ({ id: `i-${status}`, name: "Nasi Goreng", qty: 2, note: "tanpa pedas", options: ["Level 1"], status });
const ticket = (over: Partial<BoardTicket>): BoardTicket => ({
  orderId: "o1", orderNo: "A-1", queueNumber: "12", channel: "takeaway", tableCode: null, orderNote: null, arrivedAt: ago(1), column: "baru", items: [item("queued")], ...over,
});
const board = (tickets: BoardTicket[]): BoardState => ({ tickets, thresholds: { warnMin: 8, lateMin: 15 }, serverNow: NOW.toISOString() });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const show = (props: Partial<Parameters<typeof KdsBoard>[0]> & { initial: BoardState }) =>
  act(() => {
    root.render(
      createElement(KdsBoard, {
        variant: "studio",
        storeName: "Pusat",
        load: async () => props.initial,
        advance: async (): Promise<AdvanceResult> => ({ ok: true, board: props.initial }),
        ...props,
      }),
    );
  });
const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("button.kds-action")];
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("KDS board", () => {
  it("puts tickets in their column and says HAMPIR and TERLAMBAT in words", () => {
    show({
      initial: board([
        ticket({ orderId: "o1", queueNumber: "1", arrivedAt: ago(2) }),
        ticket({ orderId: "o2", queueNumber: "2", arrivedAt: ago(9) }),
        ticket({ orderId: "o3", queueNumber: "3", arrivedAt: ago(20), items: [item("preparing")] }),
      ]),
    });
    const text = host.textContent ?? "";
    expect(text).toContain("HAMPIR");
    expect(text).toContain("TERLAMBAT");
    expect(host.querySelector("#kds-baru")?.textContent).toContain("2");
    expect(host.querySelector("#kds-dimasak")?.textContent).toContain("1");
    expect(buttons().map((b) => b.getAttribute("aria-label"))).toContain("Mulai masak, pesanan 1");
  });

  it("shows how to continue when there are no orders", () => {
    show({ initial: board([]) });
    expect(host.textContent).toContain("Belum ada pesanan di dapur. Pesanan baru muncul di sini sendiri.");
  });

  it("needs a second tap to move a ticket, and forgets the first tap after a few seconds", async () => {
    const advance = vi.fn(async (): Promise<AdvanceResult> => ({ ok: true, board: board([ticket({ items: [item("preparing")] })]) }));
    show({ initial: board([ticket({})]), advance });
    await act(async () => buttons()[0].click());
    expect(advance).not.toHaveBeenCalled();
    expect(buttons()[0].textContent).toBe("Ya, mulai masak");
    await tick(5_100);
    expect(buttons()[0].textContent).toBe("Mulai masak");
    await act(async () => buttons()[0].click());
    await act(async () => buttons()[0].click());
    expect(advance).toHaveBeenCalledTimes(1);
    expect(advance).toHaveBeenCalledWith("o1");
    expect(host.querySelector("#kds-dimasak")?.textContent).toContain("1");
  });

  it("explains a refused move and keeps the ticket where it is", async () => {
    const advance = async (): Promise<AdvanceResult> => ({ ok: false, error: "Pesanan ini sudah tidak ada di dapur." });
    show({ initial: board([ticket({})]), advance });
    await act(async () => buttons()[0].click());
    await act(async () => buttons()[0].click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Pesanan ini sudah tidak ada di dapur.");
  });

  it("locks the buttons and says so when the server cannot be reached, then recovers", async () => {
    let down = true;
    const load = vi.fn(async () => {
      if (down) throw new Error("offline");
      return board([ticket({ orderId: "o9", queueNumber: "9" })]);
    });
    show({ initial: board([ticket({})]), load });
    await tick(10_000);
    expect(host.querySelector('[role="status"].kds-conn-state')?.textContent).toBe("Mencoba menyambung lagi");
    await tick(20_000);
    expect(host.querySelector('[role="status"].kds-conn-state')?.textContent).toBe("Putus");
    expect(buttons().every((b) => b.disabled)).toBe(true);
    expect(host.textContent).toContain("Tombol dikunci sampai tersambung lagi");
    expect(host.textContent).toContain("Data terakhir:");
    down = false;
    await tick(40_000);
    expect(host.querySelector('[role="status"].kds-conn-state')?.textContent).toBe("Tersambung");
    expect(buttons().every((b) => !b.disabled)).toBe(true);
  });

  it("announces a new order once, politely", async () => {
    let tickets = [ticket({})];
    show({ initial: board(tickets), load: async () => board(tickets) });
    tickets = [ticket({}), ticket({ orderId: "o2", queueNumber: "7" })];
    await tick(10_000);
    expect(host.querySelector(".kds-sr")?.textContent).toBe("Pesanan baru: 7");
    expect(host.querySelector(".kds-sr")?.getAttribute("aria-live")).toBe("polite");
  });

  it("tells how to keep the tablet awake and how to turn the sound on", () => {
    show({ initial: board([]) });
    expect(host.textContent).toContain("atur layar agar tidak tidur");
    expect(host.textContent).toContain("Nyalakan suara");
  });

  it("leaves no timer running after it is removed", async () => {
    show({ initial: board([ticket({})]) });
    await act(async () => buttons()[0].click());
    act(() => root.unmount());
    expect(vi.getTimerCount()).toBe(0);
    root = createRoot(host);
  });
});
