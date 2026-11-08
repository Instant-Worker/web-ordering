// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LateBanner } from "@/components/counter/LateBanner";

/*
 * The banner for kitchen tickets that are 10 minutes late (KSR-04): the server's count, a button only for
 * those the server lets print by hand, and a question that names the number before anything is printed.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const counter = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/counter/CounterProvider", () => ({ useCounter: () => counter.value }));

const NOW = Date.now();
const job = (id: string, over: Record<string, unknown> = {}) => ({ id, type: "kitchen_ticket", status: "queued", late: true, createdAt: new Date(NOW - 12 * 60_000).toISOString(), ...over });

function setCounter(over: Record<string, unknown> = {}, permissions = ["order.create"]) {
  counter.value = {
    late: { count: 2, jobIds: ["a", "b"], oldestCreatedAt: new Date(NOW - 12 * 60_000).toISOString() },
    printJobs: [job("a"), job("b")],
    printLate: vi.fn(async () => 2),
    snapshot: { cashier: { permissions } },
    notify: vi.fn(),
    attempt: vi.fn(async (action: () => Promise<unknown>) => action()),
    ...over,
  };
}

describe("LateBanner", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });
  const render = () => act(() => root!.render(createElement(LateBanner)));
  const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);

  it("says how many are late and for how long, and asks before it prints", async () => {
    setCounter();
    render();
    expect(host.textContent).toContain("2 tiket dapur terlambat");
    expect(host.textContent).toContain("tertua 12 menit");
    expect(button("Cetak semua yang terlambat")).toBeDefined();
    act(() => button("Cetak semua yang terlambat")!.click());
    const sheet = document.querySelector("[role=dialog]")!;
    expect(sheet.textContent).toContain("2 tiket dapur belum tercetak lebih dari 10 menit");
    expect((counter.value.printLate as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0);
    await act(async () => button("Cetak 2 tiket")!.click());
    expect((counter.value.printLate as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
    expect((counter.value.notify as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual(["success", "2 tiket dikirim ke printer."]);
  });

  it("names the tickets this device cannot print instead of promising them", () => {
    setCounter({ late: { count: 5, jobIds: ["a", "b"], oldestCreatedAt: null }, printJobs: [job("a"), job("b")] });
    render();
    act(() => button("Cetak semua yang terlambat")!.click());
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("3 tiket lain menunggu di perangkat lain");
    expect(button("Cetak 2 tiket")).toBeDefined();
  });

  it("shows the count without a button to someone the server would refuse (no order.create or order.kitchen)", () => {
    setCounter({}, ["table.manage"]);
    render();
    expect(host.textContent).toContain("2 tiket dapur terlambat");
    expect(button("Cetak semua yang terlambat")).toBeUndefined();
  });

  it("is gone when nothing is late", () => {
    setCounter({ late: { count: 0, jobIds: [], oldestCreatedAt: null } });
    render();
    expect(host.innerHTML).toBe("");
  });
});
