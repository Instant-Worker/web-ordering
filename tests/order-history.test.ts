import { describe, expect, it } from "vitest";
import { clearHistory, historyOf, HISTORY_MAX_AGE_MS, HISTORY_MAX_ENTRIES, readHistory, rememberOrder, type HistoryEntry } from "@/lib/ordering/order-history";

const NOW = Date.UTC(2026, 10, 14, 7, 0, 0);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const entry = (n: number, over: Partial<HistoryEntry> = {}): HistoryEntry => ({ id: uuid(n), slug: "nostro", brand: "Nostro Cafe", orderNo: `A-${n}`, at: NOW - n * 1000, ...over });

function memory() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k), map };
}

describe("order history", () => {
  it("remembers an order and lists newest first", () => {
    const store = memory();
    rememberOrder(store, entry(2), NOW);
    rememberOrder(store, entry(1), NOW);
    expect(readHistory(store, NOW).map((e) => e.orderNo)).toEqual(["A-1", "A-2"]);
  });

  it("does not list an order twice and keeps its first time", () => {
    const store = memory();
    rememberOrder(store, entry(1), NOW);
    rememberOrder(store, entry(1, { at: NOW }), NOW);
    const list = readHistory(store, NOW);
    expect(list).toHaveLength(1);
    expect(list[0].at).toBe(NOW - 1000);
  });

  it("drops orders older than 30 days and keeps at most 30", () => {
    const store = memory();
    rememberOrder(store, entry(1, { at: NOW - HISTORY_MAX_AGE_MS - 1 }), NOW);
    expect(readHistory(store, NOW)).toEqual([]);
    for (let n = 1; n <= HISTORY_MAX_ENTRIES + 5; n++) rememberOrder(store, entry(n), NOW);
    const list = readHistory(store, NOW);
    expect(list).toHaveLength(HISTORY_MAX_ENTRIES);
    expect(list[0].orderNo).toBe("A-1");
  });

  it("reads corrupt or foreign data as empty and skips bad rows", () => {
    const store = memory();
    store.setItem("servana-order-history", "{not json");
    expect(readHistory(store, NOW)).toEqual([]);
    store.setItem("servana-order-history", JSON.stringify({ v: 1, orders: [entry(1), { id: "x" }, null] }));
    expect(readHistory(store, NOW)).toHaveLength(1);
  });

  it("refuses an entry whose id is not an order id", () => {
    const store = memory();
    rememberOrder(store, entry(1, { id: "../../etc" }), NOW);
    expect(readHistory(store, NOW)).toEqual([]);
  });

  it("clears one brand and leaves the others", () => {
    const store = memory();
    rememberOrder(store, entry(1), NOW);
    rememberOrder(store, entry(2, { slug: "kedai", brand: "Kedai" }), NOW);
    expect(clearHistory(store, "nostro", NOW).map((e) => e.slug)).toEqual(["kedai"]);
    expect(historyOf(readHistory(store, NOW), "nostro")).toEqual([]);
    clearHistory(store, "kedai", NOW);
    expect(store.map.size).toBe(0);
  });

  it("works without storage", () => {
    expect(rememberOrder(null, entry(1), NOW)).toEqual([]);
    expect(readHistory(null, NOW)).toEqual([]);
  });
});

describe("order history pruning on read", () => {
  it("removes expired entries from storage when the list is read", () => {
    const store = memory();
    store.setItem("servana-order-history", JSON.stringify({ v: 1, orders: [entry(1), entry(2, { at: NOW - HISTORY_MAX_AGE_MS - 5 })] }));
    expect(readHistory(store, NOW)).toHaveLength(1);
    expect(JSON.parse(store.getItem("servana-order-history")!).orders).toHaveLength(1);
  });
});
