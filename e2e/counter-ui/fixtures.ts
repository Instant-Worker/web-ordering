import type { Page, Route } from "@playwright/test";

/*
 * A fake store for Servana Kasir's screens (KSR-01 to KSR-07): the page is the real app, the answers of
 * /api/counter/v1 are made here, so the screens can be driven and measured without a database. Late tickets,
 * stock and the channel switches are written to `state`, so a spec can read what the app sent.
 */

export const PALETTES = {
  nostro: { primary: "#2f5d50", primaryStrong: "#1f3e35", primaryText: "#2f5d50", onPrimary: "#ffffff", accent: "#d89245" },
  /** Near white: the brand fill is light and its text dark. */
  terang: { primary: "#fff200", primaryStrong: "#e6d800", primaryText: "#6b6500", onPrimary: "#1b1a18", accent: "#d89245" },
  /** Near black: white text on a brand that is almost the ink. */
  gelap: { primary: "#0b0b2a", primaryStrong: "#000010", primaryText: "#0b0b2a", onPrimary: "#ffffff", accent: "#d89245" },
} as const;

export type PaletteName = keyof typeof PALETTES;

const dish = (id: string, name: string, price: number, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  kind: "dish",
  sku: null,
  taxCategoryId: null,
  imageUrl: null,
  trackStock: false,
  qtyOnHand: null,
  soldOut: false,
  price: { dine_in: price, takeaway: price },
  available: { dine_in: true, takeaway: true },
  groups: [],
  ...extra,
});

export interface FakeState {
  lateIds: string[];
  claims: { jobId: string; manual: boolean }[];
  channelCalls: { channel: string; isEnabled: boolean }[];
  pauseCalls: Record<string, unknown>[];
  stockCalls: { path: string; body: Record<string, unknown> }[];
  heartbeats: number;
  isPaused: boolean;
  channels: Record<string, boolean>;
}

export function newState(over: Partial<FakeState> = {}): FakeState {
  return { lateIds: [], claims: [], channelCalls: [], pauseCalls: [], stockCalls: [], heartbeats: 0, isPaused: false, channels: { dine_in: true, takeaway: true, delivery: false }, ...over };
}

const NOW = () => new Date().toISOString();
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

function snapshot(palette: PaletteName, permissions: string[]) {
  return {
    unchanged: false,
    cursor: "c1",
    cashier: { membershipId: "m1", name: "Rina Kasir", role: "Manajer", permissions },
    shift: {
      id: "s1",
      status: "open",
      openedAt: minutesAgo(120),
      openingCash: 200000,
      expectedCash: 350000,
      countedCash: null,
      cashDifference: null,
      orderCount: 12,
      salesTotal: 1250000,
      cashIn: 0,
      cashOut: 0,
      cashSales: 150000,
      payments: [{ method: "cash", name: "Tunai", type: "cash", count: 6, amount: 150000 }],
    },
    tables: [{ id: "t1", code: "A1", area: "Dalam", capacity: 4 }],
    store: { id: "st1", code: "TBT", name: "Nostro Cafe Tebet", timezone: "Asia/Jakarta", merchant: { id: "mc1", name: "Nostro Cafe", slug: "nostro" } },
    device: { id: "d1", code: "POS-01", name: "Sunmi V2" },
    channels: ["dine_in", "takeaway"],
    menu: {
      categories: [
        { id: "k1", name: "Kopi", dishIds: ["d1", "d2", "d3"] },
        { id: "k2", name: "Makanan", dishIds: ["d4", "d5", "d6"] },
      ],
      dishes: [
        dish("d1", "Kopi Susu Gula Aren", 24000),
        dish("d2", "Hot Americano", 20000),
        dish("d3", "Es Teh Tarik", 18000),
        dish("d4", "Nasi Goreng Nostro", 38000),
        dish("d5", "Roti Bakar Keju", 22000),
        dish("d6", "Kentang Goreng", 20000),
      ],
    },
    pricing: { dine_in: { rules: [], rounding: "none" }, takeaway: { rules: [], rounding: "none" } },
    paymentMethods: [{ code: "cash", name: "Tunai", type: "cash", needsReference: false }],
    printStations: { stations: [{ id: "ps1", name: "Kasir", isCashier: true, categoryIds: [], dishIds: [] }], heldStationIds: ["ps1"] },
    brand: { name: "Nostro Cafe", palette: PALETTES[palette] },
  };
}

function stock() {
  return [
    { dishId: "d1", name: "Kopi Susu Gula Aren", qtyOnHand: 14, lowStockAt: 5, autoSoldOut: true, isLow: false, isSoldOut: false, updatedAt: NOW() },
    { dishId: "d4", name: "Nasi Goreng Nostro", qtyOnHand: 3, lowStockAt: 5, autoSoldOut: true, isLow: true, isSoldOut: false, updatedAt: NOW() },
    { dishId: "d5", name: "Roti Bakar Keju", qtyOnHand: 0, lowStockAt: 4, autoSoldOut: true, isLow: true, isSoldOut: true, updatedAt: NOW() },
  ];
}

const ok = (route: Route, data: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ data }) });

/** Answers every call of the Counter API; `permissions` decides what the cashier may do. */
export async function fakeApi(page: Page, state: FakeState, opts: { palette: PaletteName; permissions: string[] }) {
  const config = () => ({
    isPaused: state.isPaused,
    pausedUntil: null,
    channels: Object.entries(state.channels).map(([channel, isEnabled]) => ({ channel, isEnabled, paymentTiming: "pay_at_counter" })),
  });
  await page.route("**/api/counter/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/counter/v1/", "");
    const method = request.method();
    const body = request.postData() ? (JSON.parse(request.postData()!) as Record<string, unknown>) : {};
    if (path === "sync/pull") return ok(route, snapshot(opts.palette, opts.permissions));
    if (path === "orders") return ok(route, []);
    if (path === "reservations") return ok(route, { enabled: false, date: "2026-11-08", today: [], upcoming: [] });
    if (path === "service-requests" || path === "kitchen/items") return ok(route, []);
    if (path === "print-jobs/late") return ok(route, { count: state.lateIds.length });
    if (path === "print-jobs" && method === "GET") {
      return ok(
        route,
        state.lateIds.map((id, i) => ({
          id,
          type: "kitchen_ticket",
          status: "queued",
          isReprint: false,
          document: {},
          attempts: 0,
          errorCode: null,
          error: null,
          claimedByDevice: null,
          requestedByDevice: null,
          createdAt: minutesAgo(14 - i),
          station: { id: "ps1", name: "Kasir", isCashier: true },
          targetDeviceId: "d1",
          late: true,
        })),
      );
    }
    if (path === "devices/heartbeat") {
      state.heartbeats++;
      return ok(route, {
        serverTime: NOW(),
        intervalSeconds: 30,
        aliveSeconds: 90,
        lateTickets: { count: state.lateIds.length, jobIds: state.lateIds, oldestCreatedAt: state.lateIds.length ? minutesAgo(14) : null },
      });
    }
    if (/^print-jobs\/[^/]+\/claim$/.test(path)) {
      const jobId = path.split("/")[1];
      state.claims.push({ jobId, manual: body.manual === true });
      return ok(route, { claimed: false, reason: "printed", job: { id: jobId } });
    }
    if (path === "store-config" && method === "GET") return ok(route, config());
    if (path === "store-config" && method === "PATCH") {
      state.pauseCalls.push(body);
      state.isPaused = body.isPaused === true;
      return ok(route, config());
    }
    if (path.startsWith("store-config/channels/")) {
      const channel = path.split("/")[2];
      state.channelCalls.push({ channel, isEnabled: body.isEnabled === true });
      state.channels[channel] = body.isEnabled === true;
      return ok(route, config());
    }
    if (path === "stock" && method === "GET") return ok(route, stock());
    if (path === "stock/movements" || path === "stock/counts" || path.startsWith("stock/")) {
      state.stockCalls.push({ path, body });
      return ok(route, { ...stock()[0], qtyOnHand: 20 });
    }
    return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: { code: "not_found", message: "Tidak ada." } }) });
  });
  // A paired device with a signed-in cashier, as the app finds it after a restart.
  await page.addInitScript(() => {
    window.localStorage.setItem("servana.counter.device", "device-token");
    window.localStorage.setItem("servana.counter.session", "session-token");
  });
}
