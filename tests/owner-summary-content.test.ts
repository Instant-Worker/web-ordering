import { describe, expect, it } from "vitest";
import {
  buildSummary,
  consentBody,
  dayLabel,
  MAX_BODY,
  percentChange,
  renderBody,
  shiftLabels,
  shortIdr,
  summaryVariables,
  type SummaryFacts,
} from "@/lib/owner-summary/content";

/** A Thursday at three Nostro stores: Tebet steady, RSPI Bintaro down 22%, Kemang closed. */
function nostroDay(overrides: Partial<SummaryFacts> = {}): SummaryFacts {
  return {
    merchantName: "Nostro Cafe",
    merchantSlug: "nostro",
    businessDate: "2026-10-15",
    studioBaseUrl: "https://servana.example.id",
    totals: { orders: 412, net: 18_420_000, lastWeekOrders: 380, lastWeekNet: 17_050_000 },
    stores: [
      { storeId: "t", name: "Nostro Tebet", closed: false, orders: 260, net: 11_800_000, lastWeekNet: 11_000_000 },
      { storeId: "r", name: "RSPI Bintaro", closed: false, orders: 152, net: 6_620_000, lastWeekNet: 8_490_000 },
      { storeId: "k", name: "Nostro Kemang", closed: true, orders: 0, net: 0, lastWeekNet: 0 },
    ],
    cancelledOrders: 2,
    voidedItems: 5,
    voidedValue: 137_000,
    flaggedShifts: [{ storeName: "Nostro Tebet", openedAt: "15.00" }],
    foodCost: { foodCost: 3_100_000, costedSales: 10_000_000, itemSales: 13_900_000, uncostedItems: 41 },
    soldOut: [{ dish: "Almond Croissant", store: "Nostro Tebet" }],
    lowIngredients: [{ ingredient: "Susu UHT", store: "RSPI Bintaro" }],
    ...overrides,
  };
}

describe("daily summary content", () => {
  it("writes the six lines of a Nostro day from its figures", () => {
    const summary = buildSummary(nostroDay());
    expect(summary.header).toBe("Nostro Cafe · Kamis 15 Okt");
    expect(summary.lines).toHaveLength(6);
    expect(summary.lines[0]).toBe(
      "Penjualan bersih *Rp18,4 jt* dari 412 pesanan, naik 8% dari Kamis lalu. Lihat https://servana.example.id/admin/m/nostro/sales?from=2026-10-15&to=2026-10-15",
    );
    expect(summary.lines[1]).toMatch(/^RSPI Bintaro turun 22%; Nostro Kemang tutup hari ini\. Lihat https:\/\/servana\.example\.id\/admin\/m\/nostro\/sales\?/);
    // Voided items sit on orders that went through, so the link opens the day's orders, not only cancelled ones.
    expect(summary.lines[2]).toMatch(/^Batal: 2 pesanan dibatalkan, 5 item dibatalkan \(Rp137 rb\)\. Lihat .*\/orders\?from=2026-10-15&to=2026-10-15$/);
    expect(summary.lines[3]).toMatch(/^1 shift perlu dilihat: Nostro Tebet 15\.00\. Lihat .*\/anomalies\?from=2026-10-15&to=2026-10-15$/);
    // 3.1 jt of 10 jt costed; recipes cover 10 of 13.9 jt: the uncosted part is named, not counted as 0.
    expect(summary.lines[4]).toMatch(/^Food cost 31% dari penjualan menu yang punya resep \(resep mencakup 72% penjualan\); habis: Almond Croissant \(Nostro Tebet\); 1 bahan menipis\. Lihat .*\/stock$/);
    expect(summary.lines[5]).toBe("Saran: buka shift Nostro Tebet 15.00 di Studio dan tanyakan ke kasirnya sebelum menilai.");
  });

  it("reads as teks-pesan §6: the header in bold, the lines without numbers, and Studio at the end", () => {
    const summary = buildSummary(nostroDay());
    expect(renderBody(summary.header, summary.lines, "https://servana.example.id/admin/m/nostro")).toBe(summary.body);
    const rows = summary.body.split("\n");
    expect(rows[0]).toBe("*Nostro Cafe · Kamis 15 Okt*");
    expect(rows[1]).toBe("");
    expect(rows.slice(2, 8)).toEqual(summary.lines);
    expect(rows.slice(8)).toEqual(["", "Buka Studio lewat https://servana.example.id/admin/m/nostro untuk detailnya."]);
    expect(summary.body).not.toMatch(/^\d\. /m);
    // Each line stays one line, as the rules write it.
    for (const line of summary.lines) expect(line).not.toMatch(/[\n\t]| {4}/);
  });

  it("bolds the sales figure and keeps a * in the merchant's name out of the bold marks", () => {
    const summary = buildSummary(nostroDay({ merchantName: "Nostro *Cafe*" }));
    expect(summary.body.split("\n")[0]).toBe("*Nostro Cafe · Kamis 15 Okt*");
    expect(summary.lines[0]).toMatch(/^Penjualan bersih \*Rp18,4 jt\* dari/);
    // Without Studio's address there is no closing line.
    const offline = buildSummary(nostroDay({ studioBaseUrl: null }));
    expect(offline.body).not.toContain("Buka Studio");
    expect(offline.body.split("\n").at(-1)).toBe(offline.lines.at(-1));
  });

  it("never carries text that is not in the facts, such as a cashier's name", () => {
    const facts = nostroDay();
    const body = buildSummary(facts).body;
    expect(body).not.toMatch(/kasir [A-Z]/);
    // Every figure in the body comes from the facts or the date.
    const numbers = body.replace(/https?:\/\/\S+/g, "").match(/\d+(,\d+)?/g) ?? [];
    const allowed = new Set(["18,4", "412", "8", "22", "2", "5", "137", "1", "15.00", "15", "00", "31", "72", "3", "4", "6"]);
    for (const n of numbers) expect(allowed.has(n), n).toBe(true);
  });

  it("puts store names on one line", () => {
    const facts = nostroDay({ stores: [{ storeId: "t", name: "Nostro\nTebet   Raya", closed: true, orders: 0, net: 0, lastWeekNet: 0 }] });
    const summary = buildSummary({ ...facts, flaggedShifts: [], soldOut: [], lowIngredients: [] });
    expect(summary.lines[1]).toBe("Toko ditandai tutup hari ini.");
    expect(summary.body).not.toMatch(/Nostro\n/);
  });

  it("covers a single store and a quiet day", () => {
    const summary = buildSummary(
      nostroDay({
        totals: { orders: 40, net: 1_760_000, lastWeekOrders: 40, lastWeekNet: 1_760_000 },
        stores: [{ storeId: "t", name: "Nostro Tebet", closed: false, orders: 40, net: 1_760_000, lastWeekNet: 1_760_000 }],
        cancelledOrders: 0,
        voidedItems: 0,
        voidedValue: 0,
        flaggedShifts: [],
        foodCost: { foodCost: 0, costedSales: 0, itemSales: 0, uncostedItems: 0 },
        soldOut: [],
        lowIngredients: [],
      }),
    );
    expect(summary.lines).toEqual([
      "Penjualan bersih *Rp1,8 jt* dari 40 pesanan, sama dengan Kamis lalu. Lihat https://servana.example.id/admin/m/nostro/sales?from=2026-10-15&to=2026-10-15",
      "Rata-rata per pesanan Rp44 rb.",
      "Tidak ada pesanan atau item yang dibatalkan.",
      "Tidak ada shift kasir yang perlu dilihat.",
      "Stok: tidak ada menu habis atau bahan menipis.",
      "Saran: tidak ada yang perlu ditindak hari ini.",
    ]);
  });

  it("flags a store that is open without a sale, and says so when nothing sold at all", () => {
    const summary = buildSummary(
      nostroDay({
        totals: { orders: 0, net: 0, lastWeekOrders: 30, lastWeekNet: 1_200_000 },
        stores: [{ storeId: "t", name: "Nostro Tebet", closed: false, orders: 0, net: 0, lastWeekNet: 1_200_000 }],
        flaggedShifts: [],
        soldOut: [],
        lowIngredients: [],
        foodCost: { foodCost: 0, costedSales: 0, itemSales: 0, uncostedItems: 0 },
      }),
    );
    expect(summary.lines[0]).toMatch(/^Belum ada penjualan tercatat, Kamis lalu Rp1,2 jt\./);
    expect(summary.lines[1]).toMatch(/^Toko buka tapi tanpa penjualan, perlu dicek \(kasir atau internet\)\. Lihat /);
  });

  // Review 5572836877 of #398: sales count paid orders only (#372), so a store whose orders are still
  // open at the counter or on a table bill sold nothing yet, but it was working.
  it("says how many orders are still unpaid instead of calling a working store silent", () => {
    const quiet = { flaggedShifts: [], soldOut: [], lowIngredients: [], foodCost: { foodCost: 0, costedSales: 0, itemSales: 0, uncostedItems: 0 } };
    const single = buildSummary(
      nostroDay({
        ...quiet,
        totals: { orders: 0, net: 0, lastWeekOrders: 30, lastWeekNet: 1_200_000, unpaidOrders: 3 },
        stores: [{ storeId: "t", name: "Nostro Tebet", closed: false, orders: 0, net: 0, lastWeekNet: 1_200_000, unpaidOrders: 3 }],
      }),
    );
    expect(single.lines[0]).toMatch(/^Belum ada penjualan dibayar, 3 pesanan belum dibayar; Kamis lalu Rp1,2 jt\./);
    expect(single.lines[1]).toMatch(/^Toko buka, 3 pesanan belum dibayar\./);
    expect(single.body).not.toContain("perlu dicek");

    const several = buildSummary(
      nostroDay({
        ...quiet,
        totals: { orders: 10, net: 1_000_000, lastWeekOrders: 20, lastWeekNet: 2_000_000, unpaidOrders: 2 },
        stores: [
          { storeId: "t", name: "Nostro Tebet", closed: false, orders: 10, net: 1_000_000, lastWeekNet: 1_000_000 },
          { storeId: "r", name: "RSPI Bintaro", closed: false, orders: 0, net: 0, lastWeekNet: 1_000_000, unpaidOrders: 2 },
          { storeId: "k", name: "Nostro Kemang", closed: false, orders: 0, net: 0, lastWeekNet: 0 },
        ],
      }),
    );
    expect(several.lines[0]).toMatch(/^Penjualan bersih \*Rp1 jt\* dari 10 pesanan, turun 50% dari Kamis lalu; 2 pesanan belum dibayar\./);
    expect(several.lines[1]).toContain("RSPI Bintaro 2 pesanan belum dibayar");
    expect(several.lines[1]).toContain("Nostro Kemang buka tanpa penjualan, perlu dicek (kasir atau internet)");
    expect(several.lines[1]).not.toContain("RSPI Bintaro buka tanpa penjualan");
  });

  it("names a missing recipe instead of a 0% food cost", () => {
    const summary = buildSummary(nostroDay({ foodCost: { foodCost: 0, costedSales: 0, itemSales: 5_000_000, uncostedItems: 120 }, soldOut: [], lowIngredients: [] }));
    expect(summary.lines[4]).toBe("Food cost belum dihitung: 120 item terjual belum punya resep. Lihat https://servana.example.id/admin/m/nostro/stock/ingredients");
    expect(summary.body).not.toMatch(/Food cost 0%/);
  });

  it("never claims a comparison for stores that sold nothing on the same day last week", () => {
    const empty = { flaggedShifts: [], soldOut: [], lowIngredients: [], cancelledOrders: 0, voidedItems: 0, voidedValue: 0 };
    // Two stores, both new: Rp3 jt today, Rp0 last Thursday.
    const both = buildSummary(
      nostroDay({
        ...empty,
        totals: { orders: 30, net: 3_000_000, lastWeekOrders: 0, lastWeekNet: 0 },
        stores: [
          { storeId: "t", name: "Nostro Tebet", closed: false, orders: 20, net: 2_000_000, lastWeekNet: 0 },
          { storeId: "r", name: "RSPI Bintaro", closed: false, orders: 10, net: 1_000_000, lastWeekNet: 0 },
        ],
      }),
    );
    expect(both.lines[0]).toMatch(/^Penjualan bersih \*Rp3 jt\* dari 30 pesanan, Kamis lalu belum ada penjualan\./);
    // The store line links to Laporan, where the day's per-store sales are.
    expect(both.lines[1]).toBe("Belum ada pembanding Kamis lalu. Lihat https://servana.example.id/admin/m/nostro/sales?from=2026-10-15&to=2026-10-15");
    expect(both.body).not.toMatch(/±/);
    // #501: after another part and a semicolon it goes on in lower case.
    const withSilent = buildSummary(
      nostroDay({
        ...empty,
        totals: { orders: 30, net: 3_000_000, lastWeekOrders: 0, lastWeekNet: 0 },
        stores: [
          { storeId: "t", name: "Nostro Tebet", closed: false, orders: 30, net: 3_000_000, lastWeekNet: 0 },
          { storeId: "r", name: "RSPI Bintaro", closed: false, orders: 0, net: 0, lastWeekNet: 0 },
        ],
      }),
    );
    expect(withSilent.lines[1]).toMatch(/^RSPI Bintaro buka tanpa penjualan, perlu dicek \(kasir atau internet\); belum ada pembanding Kamis lalu\./);
    // One new store beside one steady store: only the new one is named, and no "Semua ... ±20%".
    const mixed = buildSummary(
      nostroDay({
        ...empty,
        totals: { orders: 30, net: 3_000_000, lastWeekOrders: 20, lastWeekNet: 2_000_000 },
        stores: [
          { storeId: "t", name: "Nostro Tebet", closed: false, orders: 20, net: 2_000_000, lastWeekNet: 2_000_000 },
          { storeId: "r", name: "RSPI Bintaro", closed: false, orders: 10, net: 1_000_000, lastWeekNet: 0 },
        ],
      }),
    );
    expect(mixed.lines[1]).toMatch(/^RSPI Bintaro belum ada pembanding Kamis lalu\. Lihat .*\/sales\?from=2026-10-15&to=2026-10-15$/);
    // Every store with a baseline and within the band: the "Semua" sentence still applies.
    const steady = buildSummary(
      nostroDay({
        ...empty,
        stores: [
          { storeId: "t", name: "Nostro Tebet", closed: false, orders: 20, net: 2_000_000, lastWeekNet: 2_000_000 },
          { storeId: "r", name: "RSPI Bintaro", closed: false, orders: 10, net: 1_000_000, lastWeekNet: 950_000 },
        ],
      }),
    );
    // Nothing to look at: no link.
    expect(steady.lines[1]).toBe("Semua 2 cabang dalam ±20% dari Kamis lalu.");
  });

  it("links the cancellation line to what it reports", () => {
    const only = (cancelledOrders: number, voidedItems: number) =>
      buildSummary(nostroDay({ cancelledOrders, voidedItems, voidedValue: voidedItems * 25_000, flaggedShifts: [], soldOut: [], lowIngredients: [] })).lines[2];
    expect(only(2, 0)).toMatch(/\/orders\?from=2026-10-15&to=2026-10-15&status=cancelled$/);
    expect(only(0, 5)).toMatch(/^Batal: 5 item dibatalkan \(Rp125 rb\)\. Lihat .*\/orders\?from=2026-10-15&to=2026-10-15$/);
    expect(only(0, 0)).toBe("Tidak ada pesanan atau item yang dibatalkan.");
  });

  it("tells apart two shifts opened at one store in the same minute, without a name", () => {
    const base = { soldOut: [], lowIngredients: [] };
    const two = buildSummary(
      nostroDay({
        ...base,
        flaggedShifts: [
          { storeName: "Kedai QA Satu", openedAt: "22.28", cashier: "Kasir 1" },
          { storeName: "Kedai QA Satu", openedAt: "22.28", cashier: "Kasir 2" },
        ],
      }),
    );
    expect(two.lines[3]).toMatch(/^2 shift perlu dilihat: Kedai QA Satu 22\.28 \(Kasir 1\) dan Kedai QA Satu 22\.28 \(Kasir 2\)\. Lihat /);
    expect(two.lines[5]).toBe("Saran: buka shift Kedai QA Satu 22.28 (Kasir 1) di Studio dan tanyakan ke kasirnya sebelum menilai.");
    // Same cashier twice (or no number): one name with the count, never the same name twice.
    const same = buildSummary(
      nostroDay({
        ...base,
        flaggedShifts: [
          { storeName: "Kedai QA Satu", openedAt: "22.28", cashier: "Kasir 1" },
          { storeName: "Kedai QA Satu", openedAt: "22.28", cashier: "Kasir 1" },
        ],
      }),
    );
    expect(same.lines[3]).toMatch(/^2 shift perlu dilihat: Kedai QA Satu 22\.28 \(Kasir 1\) \(2 shift\)\. Lihat /);
    expect(shiftLabels([{ storeName: "A", openedAt: "08.00" }, { storeName: "A", openedAt: "08.00" }])).toEqual(["A 08.00 (2 shift)"]);
    // Different minutes need nothing more.
    expect(shiftLabels([{ storeName: "A", openedAt: "08.00", cashier: "Kasir 1" }, { storeName: "A", openedAt: "09.00", cashier: "Kasir 2" }])).toEqual(["A 08.00", "A 09.00"]);
  });

  it("links where the issue is, and the food cost figure when no stock ran out", () => {
    const quiet = buildSummary(nostroDay({ soldOut: [], lowIngredients: [] }));
    expect(quiet.lines[4]).toMatch(/^Food cost 31% dari penjualan menu yang punya resep \(resep mencakup 72% penjualan\)\. Lihat https:\/\/servana\.example\.id\/admin\/m\/nostro\/stock\/ingredients$/);
    // A sold-out dish and a low ingredient: the dish wins, on Stok barang jadi.
    expect(buildSummary(nostroDay()).lines[4]).toMatch(/\/stock$/);
    // Only a low ingredient: Bahan & resep, the page that lists it, even with nothing sold.
    expect(buildSummary(nostroDay({ soldOut: [] })).lines[4]).toMatch(/1 bahan menipis\. Lihat .*\/stock\/ingredients$/);
    expect(
      buildSummary(nostroDay({ soldOut: [], foodCost: { foodCost: 0, costedSales: 0, itemSales: 0, uncostedItems: 0 } })).lines[4],
    ).toMatch(/^1 bahan menipis\. Lihat .*\/stock\/ingredients$/);
    // Nothing sold: no figure, no link.
    expect(buildSummary(nostroDay({ soldOut: [], lowIngredients: [], foodCost: { foodCost: 0, costedSales: 0, itemSales: 0, uncostedItems: 0 } })).lines[4]).toBe(
      "Stok: tidak ada menu habis atau bahan menipis.",
    );
  });

  it("picks one suggestion by priority", () => {
    const base = { flaggedShifts: [], soldOut: [], lowIngredients: [] };
    expect(buildSummary(nostroDay(base)).lines[5]).toBe("Saran: cari tahu apa yang berbeda di RSPI Bintaro dibanding Kamis lalu.");
    const steady = nostroDay({ ...base, stores: [nostroDay().stores[0]] });
    expect(buildSummary({ ...steady, soldOut: [{ dish: "Almond Croissant", store: "Nostro Tebet" }] }).lines[5]).toBe(
      "Saran: siapkan stok Almond Croissant di Nostro Tebet untuk besok.",
    );
    expect(buildSummary({ ...steady, lowIngredients: [{ ingredient: "Susu UHT", store: "Nostro Tebet" }] }).lines[5]).toBe("Saran: belanja Susu UHT untuk Nostro Tebet.");
  });

  it("adds the order-by-WhatsApp lines right after the sales line, each only when it applies (ORD2-07 d4)", () => {
    const wa = { orders: 3, total: 1_250_500, stopped: 2, waiting: 1, quota: { percent: 85, used: 4250, limit: 5000 } };
    const all = buildSummary(nostroDay({ waOrder: wa }));
    expect(all.lines).toHaveLength(10);
    expect(all.lines.slice(1, 5)).toEqual([
      "Pesanan WhatsApp masuk: 3 pesanan, Rp1.250.500.",
      "Dibatalkan atau tidak dilanjutkan: 2.",
      "Menunggu staf: 1 percakapan.",
      "Kuota pesanan AI terpakai 85 persen (4.250 dari 5.000) bulan ini.",
    ]);
    // Only what happened.
    expect(buildSummary(nostroDay({ waOrder: { ...wa, orders: 0, total: 0, stopped: 0, waiting: 0 } })).lines.slice(1, 2)).toEqual([
      "Kuota pesanan AI terpakai 85 persen (4.250 dari 5.000) bulan ini.",
    ]);
    expect(buildSummary(nostroDay({ waOrder: { orders: 0, total: 0, stopped: 1, waiting: 0, quota: null } })).lines.slice(1, 2)).toEqual(["Dibatalkan atau tidak dilanjutkan: 1."]);
    // Nothing happened: six lines, no "0 pesanan".
    for (const empty of [undefined, { orders: 0, total: 0, stopped: 0, waiting: 0, quota: null }]) {
      const quiet = buildSummary(nostroDay({ waOrder: empty }));
      expect(quiet.lines).toHaveLength(6);
      expect(quiet.body).not.toMatch(/Pesanan WhatsApp masuk|tidak dilanjutkan|Menunggu staf|Kuota pesanan|0 pesanan/);
    }
  });

  it("drops the WhatsApp lines in a fixed order when the body is too long: the quota first, \"Menunggu staf\" last (ORD2-07 d4)", () => {
    const wa = { orders: 3, total: 1_250_500, stopped: 2, waiting: 1, quota: { percent: 85, used: 4250, limit: 5000 } };
    const shape = (pad: number) => {
      const content = buildSummary(nostroDay({ waOrder: wa, soldOut: [{ dish: "H".repeat(pad), store: "Nostro Tebet" }] }));
      expect(content.body.length).toBeLessThanOrEqual(MAX_BODY);
      return content.lines.filter((l) => /^(Pesanan WhatsApp masuk|Dibatalkan atau tidak|Menunggu staf|Kuota pesanan)/.test(l)).map((l) => l.split(":")[0].split(" ")[0]);
    };
    const seen = new Set<string>();
    for (let pad = 0; pad <= 600; pad += 5) {
      // Past this the six lines alone are too long, which is not what this test is about.
      try {
        buildSummary(nostroDay({ soldOut: [{ dish: "H".repeat(pad), store: "Nostro Tebet" }] }));
      } catch {
        break;
      }
      const kept = shape(pad);
      seen.add(kept.join("|"));
      // Whatever is left keeps "Menunggu staf" while any other line is kept.
      if (kept.length > 0) expect(kept).toContain("Menunggu");
    }
    // Every step of the order shows up: all four, three without the quota, two, only the waiting, none.
    expect([...seen].map((k) => (k ? k.split("|").length : 0)).sort()).toEqual(expect.arrayContaining([0, 1, 2, 3, 4]));
    expect(seen.has("Menunggu")).toBe(true);
  });

  it("names every line in the variables, with extra lines as baris_7 and on", () => {
    const wa = { orders: 3, total: 1_250_500, stopped: 2, waiting: 1, quota: { percent: 85, used: 4250, limit: 5000 } };
    const vars = summaryVariables(buildSummary(nostroDay({ waOrder: wa })));
    expect(Object.keys(vars)).toEqual(["judul", "baris_1", "baris_2", "baris_3", "baris_4", "baris_5", "baris_6", "baris_7", "baris_8", "baris_9", "baris_10"]);
    expect(Object.keys(summaryVariables(buildSummary(nostroDay())))).toHaveLength(7);
  });

  it("suggests the WhatsApp guests who need people after a shift and a silent store, before a store that dropped (ADR-090, part d4)", () => {
    const base = { flaggedShifts: [], soldOut: [], lowIngredients: [] };
    const words = (n: number) => `Saran: ${n} percakapan WhatsApp hari ini perlu staf atau gagal dibalas agen. Buka beranda Studio untuk melihatnya.`;
    // Before the store that dropped, with the link to Studio's home (where the list is), same words for one or many.
    expect(buildSummary(nostroDay({ ...base, waOrderAttention: 1 })).lines[5]).toBe(`${words(1)} Lihat https://servana.example.id/admin/m/nostro`);
    expect(buildSummary(nostroDay({ ...base, waOrderAttention: 7 })).lines[5]).toBe(`${words(7)} Lihat https://servana.example.id/admin/m/nostro`);
    // Not at all when none, and never the sixth-plus line: the lines stay six.
    expect(buildSummary(nostroDay({ ...base, waOrderAttention: 0 })).lines[5]).toBe("Saran: cari tahu apa yang berbeda di RSPI Bintaro dibanding Kamis lalu.");
    expect(buildSummary(nostroDay({ ...base, waOrderAttention: 3 })).lines).toHaveLength(6);
    // After a flagged shift and after a store open without a sale.
    expect(buildSummary(nostroDay({ waOrderAttention: 3 })).lines[5]).toMatch(/^Saran: buka shift /);
    const silent = nostroDay({ ...base, stores: [{ storeId: "x", name: "Nostro Kemang", closed: false, orders: 0, net: 0, lastWeekNet: 900_000 }], waOrderAttention: 3 });
    expect(buildSummary(silent).lines[5]).toBe("Saran: cek kasir dan internet di Nostro Kemang sebelum buka besok.");
    // No number of a guest and no message: only the count.
    expect(buildSummary(nostroDay({ ...base, waOrderAttention: 2 })).body).not.toMatch(/\+62|0812/);
    // Without a Studio address the words stand alone.
    expect(buildSummary({ ...nostroDay({ ...base, waOrderAttention: 2 }), studioBaseUrl: null }).lines[5]).toBe(words(2));
  });

  it("drops links before going over WhatsApp's limit", () => {
    const long = "Cabang Dengan Nama Yang Sangat Panjang Sekali";
    const summary = buildSummary(
      nostroDay({
        studioBaseUrl: `https://${"x".repeat(40)}.example.id`,
        stores: [1, 2, 3, 4].map((i) => ({ storeId: String(i), name: `${long} ${i}`, closed: false, orders: 10, net: 100_000 * i, lastWeekNet: 900_000 })),
        flaggedShifts: [1, 2, 3].map((i) => ({ storeName: `${long} ${i}`, openedAt: "07.00" })),
        soldOut: [1, 2, 3].map((i) => ({ dish: `Menu Panjang Sekali ${i}`, store: `${long} ${i}` })),
      }),
    );
    expect(summary.body.length).toBeLessThanOrEqual(MAX_BODY);
    // The per-line links go first; the closing line always keeps the way into Studio.
    expect(summary.body).toMatch(/Buka Studio lewat https:\/\/x+\.example\.id\/admin\/m\/nostro untuk detailnya\.$/);
  });

  it("leaves links out when Studio's address is unknown", () => {
    expect(buildSummary(nostroDay({ studioBaseUrl: null })).body).not.toContain("Lihat");
  });

  it("formats money and change in whole numbers", () => {
    expect(shortIdr(850_400)).toBe("Rp850 rb");
    expect(shortIdr(999_600)).toBe("Rp1 jt");
    expect(shortIdr(18_420_000)).toBe("Rp18,4 jt");
    expect(shortIdr(1_250_000_000)).toBe("Rp1,3 M");
    expect(shortIdr(500)).toBe("Rp500");
    expect(() => shortIdr(1.5)).toThrow();
    expect(percentChange(78, 100)).toBe(-22);
    expect(percentChange(5, 0)).toBeNull();
    expect(dayLabel("2026-10-16")).toBe("Jumat 16 Okt");
  });

  it("writes the confirmation with the merchant's name only", () => {
    expect(consentBody("Sari", "Nostro Cafe", "https://servana.example.id/ringkasan-harian/setuju/abc")).toBe(
      "Halo Sari, Nostro Cafe ingin mengirim ringkasan penjualan harian ke nomor ini lewat WhatsApp. Setuju atau tolak di sini: https://servana.example.id/ringkasan-harian/setuju/abc",
    );
  });
});

describe("the Ringkasan harian page shows the summary as WhatsApp does (#539, f1-ringkasan-wa)", () => {
  it("renders *x* as bold in the preview and in the sent list", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("src/app/admin/(app)/m/[merchant]/ringkasan-harian/page.tsx", "utf8");
    expect(page).toContain("<WhatsAppText text={preview.content.body} />");
    expect(page).toContain("<WhatsAppText text={m.body} />");
  });
});
