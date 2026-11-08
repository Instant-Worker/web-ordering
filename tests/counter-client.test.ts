import { describe, expect, it } from "vitest";
import { CounterApiError, CounterClient, newUuid, staleCartMessage } from "@/lib/counter/api";
import { brandPalette, contrast } from "@/lib/brand/palette";
import { brandVars, readBrand } from "@/lib/counter/brand";
import { addLine, discountValue, indexMenu, orderItems, pickLabels, setQty, unitPrice, type CartLine } from "@/lib/counter/cart";
import { methodRangeProblem, quickCash } from "@/lib/counter/cash";
import { LocalJournal } from "@/lib/counter/storage";
import type { SnapshotDish } from "@/lib/counter/types";
import type { JournalJob } from "@/lib/printing/spooler";

/* The Counter app's browser-side pieces that do not need a server: the API client, the cart, the journal, brand colours. */

function dish(id: string, name: string, price: number, groups: SnapshotDish["groups"] = []): SnapshotDish {
  return {
    id,
    name,
    kind: "dish",
    sku: null,
    taxCategoryId: null,
    imageUrl: null,
    trackStock: false,
    qtyOnHand: null,
    soldOut: false,
    price: { takeaway: price, dine_in: price + 2_000 },
    available: { takeaway: true, dine_in: true },
    groups,
  };
}

const option = (id: string, dishId: string, name: string, delta: number, maxQty = 1) => ({
  id,
  dishId,
  name,
  isDefault: false,
  maxQty,
  priceDelta: { takeaway: delta, dine_in: delta },
});

const menu = indexMenu({
  menu: {
    categories: [],
    dishes: [
      dish("kopi", "Kopi Susu", 20_000, [
        { id: "g-milk", name: "Susu", minSelect: 0, maxSelect: 1, options: [option("o-oat", "oat", "Oat milk", 8_000)] },
        { id: "g-extra", name: "Tambahan", minSelect: 0, maxSelect: 2, options: [option("o-shot", "shot", "Extra shot", 6_000, 2)] },
      ]),
      dish("oat", "Oat milk", 0, [{ id: "g-oat", name: "Takaran", minSelect: 0, maxSelect: 1, options: [option("o-more", "more", "Extra oat", 3_000)] }]),
      dish("shot", "Extra shot", 0),
      dish("more", "Extra oat", 0),
    ],
  },
});

describe("Counter cart", () => {
  const picks = [
    { optionId: "o-oat", qty: 1, picks: [{ optionId: "o-more", qty: 1, picks: [] }] },
    { optionId: "o-shot", qty: 2, picks: [] },
  ];

  it("prices a unit with nested options per unit of their parent, per channel", () => {
    expect(unitPrice(menu, "kopi", picks, "takeaway")).toBe(20_000 + 8_000 + 3_000 + 12_000);
    expect(unitPrice(menu, "kopi", picks, "dine_in")).toBe(22_000 + 8_000 + 3_000 + 12_000);
  });

  it("merges the same dish with the same picks and note, in any order, and keeps others apart", () => {
    const a: CartLine = { key: "1", dishId: "kopi", qty: 1, note: "", picks };
    let lines = addLine([], a);
    lines = addLine(lines, { ...a, key: "2", picks: [...picks].reverse() });
    expect(lines).toHaveLength(1);
    expect(lines[0].qty).toBe(2);
    lines = addLine(lines, { ...a, key: "3", note: "Panas" });
    expect(lines).toHaveLength(2);
    expect(setQty(lines, "1", 0).map((l) => l.key)).toEqual(["3"]);
  });

  it("sends every item and option with its own id, made once", () => {
    let n = 0;
    const items = orderItems([{ key: "1", dishId: "kopi", qty: 2, note: " Panas ", picks }], () => `id-${++n}`);
    expect(items).toEqual([
      {
        id: "id-1",
        dishId: "kopi",
        qty: 2,
        note: "Panas",
        options: [
          { id: "id-2", optionId: "o-oat", qty: 1, options: [{ id: "id-3", optionId: "o-more", qty: 1 }] },
          { id: "id-4", optionId: "o-shot", qty: 2 },
        ],
      },
    ]);
  });

  it("labels nested picks for the cart line", () => {
    expect(pickLabels(menu, picks)).toEqual(["Oat milk", "Oat milk: Extra oat", "2× Extra shot"]);
  });

  it("caps a discount at the subtotal and applies the server's percent rule", () => {
    expect(discountValue({ kind: "amount", value: "50000", reason: "x" }, 30_000)).toBe(30_000);
    expect(discountValue({ kind: "percent", value: "10", reason: "x" }, 91_000)).toBe(9_100);
    expect(discountValue({ kind: "percent", value: "12.5", reason: "x" }, 10_001)).toBe(1_250);
    expect(discountValue({ kind: "percent", value: "101", reason: "x" }, 10_000)).toBe(0);
    expect(discountValue({ kind: "percent", value: "1.2345", reason: "x" }, 10_000)).toBe(0);
    expect(discountValue(null, 10_000)).toBe(0);
  });

  it("offers exact cash and the round notes above it", () => {
    expect(quickCash(45_100)).toEqual([45_100, 50_000, 60_000, 100_000]);
    expect(quickCash(50_000)).toEqual([50_000, 60_000, 100_000]);
  });
});

describe("Counter API client", () => {
  const recorder = (response: () => Response | Promise<Response>) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const client = new CounterClient({
      deviceToken: "dev",
      sessionToken: "ses",
      newId: () => "generated",
      fetch: async (url, init) => {
        calls.push({ url: String(url), init: init ?? {} });
        return response();
      },
    });
    return { client, calls };
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("sends the device and session tokens, and an idempotency key on writes only", async () => {
    const { client, calls } = recorder(() => json(200, { data: { ok: true } }));
    expect(await client.get("me")).toEqual({ ok: true });
    await client.send("POST", "/orders", { id: "o" }, "key-1");
    await client.send("POST", "auth/logout");
    const headers = calls.map((c) => c.init.headers as Record<string, string>);
    expect(calls.map((c) => c.url)).toEqual(["/api/counter/v1/me", "/api/counter/v1/orders", "/api/counter/v1/auth/logout"]);
    expect(headers[0]).toMatchObject({ "x-device-token": "dev", authorization: "Bearer ses" });
    expect(headers[0]["idempotency-key"]).toBeUndefined();
    expect(headers[1]).toMatchObject({ "idempotency-key": "key-1", "content-type": "application/json" });
    expect(calls[1].init.body).toBe('{"id":"o"}');
    expect(headers[2]["idempotency-key"]).toBe("generated");
  });

  it("turns API errors into CounterApiError with their details", async () => {
    const { client } = recorder(() => json(409, { error: { code: "price_changed", message: "Harga berubah", details: { totals: { grandTotal: 1 } } } }));
    const error = await client.send("POST", "orders", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CounterApiError);
    expect(error).toMatchObject({ code: "price_changed", status: 409, details: { totals: { grandTotal: 1 } }, isNetwork: false });
  });

  it("treats no answer, and a server failure without a body, as a network problem to retry with the same key", async () => {
    const offline = new CounterClient({ deviceToken: null, sessionToken: null, fetch: async () => Promise.reject(new TypeError("Failed to fetch")) });
    expect(await offline.get("me").catch((e: unknown) => e)).toMatchObject({ code: "network", isNetwork: true });
    const { client } = recorder(() => new Response("<html>Bad gateway</html>", { status: 502 }));
    expect(await client.get("me").catch((e: unknown) => e)).toMatchObject({ code: "network", status: 502 });
  });

  it("changes tokens in place when a device pairs or a cashier signs out", async () => {
    const { client, calls } = recorder(() => json(200, { data: null }));
    client.setDeviceToken("new-device");
    client.setSessionToken(null);
    await client.get("me");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["x-device-token"]).toBe("new-device");
    expect(headers.authorization).toBeUndefined();
  });
});

describe("Counter ids", () => {
  it("makes v4 UUIDs without crypto.randomUUID, as on a Counter opened over plain HTTP", () => {
    const original = crypto.randomUUID;
    Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
    try {
      const ids = new Set(Array.from({ length: 50 }, () => newUuid()));
      expect(ids.size).toBe(50);
      for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      Object.defineProperty(crypto, "randomUUID", { value: original, configurable: true });
    }
  });
});

describe("Counter print journal", () => {
  it("keeps one entry per job across restarts and survives unreadable storage", async () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const job = { id: "job-1", document: null } as JournalJob;
    await new LocalJournal("j", storage).save({ stage: "claiming", jobId: "job-1", job, claimKey: "k" });
    await new LocalJournal("j", storage).save({ stage: "sending", jobId: "job-1", job, attempt: 1 });
    expect(await new LocalJournal("j", storage).load()).toEqual([{ stage: "sending", jobId: "job-1", job, attempt: 1 }]);
    await new LocalJournal("j", storage).remove("job-1");
    expect(await new LocalJournal("j", storage).load()).toEqual([]);
    store.set("j", "{not json");
    expect(await new LocalJournal("j", storage).load()).toEqual([]);
  });

  it("keeps no customer data in plain storage, even when handed a job with its document", async () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const document = { kind: "receipt", customerName: "Rina Wulandari", phone: "0812-5555-0101", items: [{ name: "Kopi", note: "Tanpa gula" }] };
    const job = { id: "job-1", type: "receipt", document } as unknown as JournalJob;
    await new LocalJournal("j", storage).save({ stage: "sending", jobId: "job-1", job, attempt: 1 });
    expect(store.get("j")).not.toMatch(/Rina|0812|Tanpa gula|Kopi/);
    expect(await new LocalJournal("j", storage).load()).toEqual([
      { stage: "sending", jobId: "job-1", job: { id: "job-1", type: "receipt", document: null }, attempt: 1 },
    ]);

    // An entry an older app version saved with the document is rewritten without it on the next load.
    store.set("j", JSON.stringify({ "job-2": { stage: "claiming", jobId: "job-2", claimKey: "k", job: { id: "job-2", document } } }));
    const [entry] = await new LocalJournal("j", storage).load();
    expect(entry).toMatchObject({ stage: "claiming", claimKey: "k", job: { id: "job-2", document: null } });
    expect(store.get("j")).not.toMatch(/Rina|0812|Tanpa gula|Kopi/);
  });
});

describe("Counter brand", () => {
  const palette = { primary: "#2f5d50", primaryText: "#2f5d50", primaryStrong: "#1f3e35", onPrimary: "#ffffff", accent: "#d89245" };

  it("takes the palette Servana Studio worked out", () => {
    const brand = readBrand({ name: "Nostro", markUrl: "https://cdn.servana.test/mark.png", palette });
    expect(brand).toMatchObject({ name: "Nostro", markUrl: "https://cdn.servana.test/mark.png" });
    expect(brandVars(brand)).toEqual({
      "--c-brand": "#2f5d50",
      "--c-on-brand": "#ffffff",
      "--c-brand-strong": "#1f3e35",
      "--c-brand-text": "#2f5d50",
      "--c-accent": "#d89245",
    });
  });

  it("reads the palette exactly as Studio builds it", () => {
    const palette = brandPalette({ primary: "#f2c200", secondary: "#211c18", accent: "#d89245" });
    const vars = brandVars(readBrand({ name: "Kuning", palette }));
    expect(vars).toMatchObject({ "--c-brand": palette.primary, "--c-on-brand": palette.onPrimary, "--c-brand-text": palette.primaryText });
  });

  it("keeps a colour pair only while it reads (KSR-01): three extreme brands never leave a button unreadable", () => {
    const luminous = brandPalette({ primary: "#fff200", secondary: "#211c18", accent: "#d89245" });
    const dark = brandPalette({ primary: "#0b0b2a", secondary: "#211c18", accent: "#d89245" });
    const mid = brandPalette({ primary: "#7a7a7a", secondary: "#211c18", accent: "#d89245" });
    for (const palette of [luminous, dark, mid]) {
      const vars = brandVars(readBrand({ palette }));
      if (vars["--c-brand"]) {
        expect(contrast(vars["--c-brand"], vars["--c-on-brand"])).toBeGreaterThanOrEqual(4.5);
        expect(contrast(vars["--c-brand-strong"], vars["--c-on-brand"])).toBeGreaterThanOrEqual(4.5);
        expect(contrast(vars["--c-brand-text"], "#ffffff")).toBeGreaterThanOrEqual(4.5);
      }
    }
    // A palette whose pair does not read is dropped, so the default pair stays; its text shade is darkened.
    expect(brandVars(readBrand({ palette: { primary: "#f2c200", onPrimary: "#ffffff", primaryText: "#f2c200", accent: "#d89245" } }))).toEqual({ "--c-accent": "#d89245" });
    const pale = brandVars(readBrand({ palette: { primary: "#f2c200", onPrimary: "#1b1a18", primaryText: "#f2c200", primaryStrong: "#2a2a10" } }));
    expect(pale["--c-brand-strong"]).toBe("#f2c200");
    expect(contrast(pale["--c-brand-text"], "#ffffff")).toBeGreaterThanOrEqual(4.5);
    // An accent too dark for the ink that sits on it is dropped.
    expect(brandVars(readBrand({ palette: { accent: "#222222" } }))).toEqual({});
  });

  it("ignores anything that is not a plain colour or a safe image URL", () => {
    const brand = readBrand({
      markUrl: "javascript:alert(1)",
      logoUrl: "//evil.test/logo.png",
      palette: { primary: "red; background: url(x)", onPrimary: "#fff", accent: "#12345g" },
    });
    expect(brand.markUrl).toBeNull();
    expect(brandVars(brand)).toEqual({});
    expect(brandVars(readBrand(null))).toEqual({});
    expect(readBrand({ logoUrl: "/brand/logo.png" }).markUrl).toBe("/brand/logo.png");
  });

  it("keeps the brand fill and its text colour together", () => {
    expect(brandVars(readBrand({ palette: { primary: "#2f5d50" } }))).toEqual({});
  });
});

describe("Counter method range", () => {
  // The pay sheet's warning for cash, card and QRIS alike, the rule the server applies (review of #194).
  const qris = { minAmount: 60_000, maxAmount: 120_000 };

  it("warns above the maximum, even for the payment that clears the bill", () => {
    expect(methodRangeProblem(qris, 150_000, 150_000)).toEqual({ kind: "max", limit: 120_000 });
  });

  it("warns below the minimum unless the payment clears the bill", () => {
    expect(methodRangeProblem(qris, 50_000, 150_000)).toEqual({ kind: "min", limit: 60_000 });
    expect(methodRangeProblem(qris, 50_000, 50_000)).toBeNull();
  });

  it("says nothing inside the range, or when the store set none or the server sent none", () => {
    expect(methodRangeProblem(qris, 60_000, 150_000)).toBeNull();
    expect(methodRangeProblem(qris, 120_000, 150_000)).toBeNull();
    expect(methodRangeProblem({ minAmount: null, maxAmount: null }, 5_000, 150_000)).toBeNull();
    expect(methodRangeProblem(undefined, 5_000, 150_000)).toBeNull();
  });
});

// #401: a refusal that means the till's prices are stale reprices the cart instead of asking again.
describe("staleCartMessage", () => {
  it("names a price change, a sold-out dish and a basket that changed after the manager's PIN", () => {
    expect(staleCartMessage(new CounterApiError("price_changed", "Harga atau biaya berubah.", 409, {}))).toBe(
      "Harga berubah. Keranjang sudah dihitung ulang; periksa total lalu kirim lagi.",
    );
    expect(staleCartMessage(new CounterApiError("unavailable", "Croissant sedang habis.", 409, {}))).toBe("Croissant sedang habis.");
    expect(staleCartMessage(new CounterApiError("forbidden", "Isi pesanan berubah. Minta PIN lagi.", 403, { reason: "approval_basket_changed" }))).toBe(
      "Harga atau isi pesanan berubah. Keranjang sudah dihitung ulang; periksa total lalu kirim lagi.",
    );
  });

  it("leaves every other refusal to its own handling", () => {
    expect(staleCartMessage(new CounterApiError("forbidden", "Izin manajer untuk perubahan lain.", 403, { reason: "approval_mismatch" }))).toBeNull();
    expect(staleCartMessage(new CounterApiError("network", "Koneksi terputus.", 0, undefined))).toBeNull();
    expect(staleCartMessage(new Error("boom"))).toBeNull();
  });
});
