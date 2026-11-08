// @vitest-environment happy-dom
import { randomUUID } from "node:crypto";
/**
 * Kasus uji #688 — Counter: akun Dapur melihat layar Jual dengan menu lengkap (tugas #92, sebelum kode #56).
 *
 * Diukur di origin/main 9f247bae, 2 Nov 2026. Pertanyaan (2) dari issue — "apakah server menolak pesanan
 * baru dari akun Dapur" — sudah dijawab kode dan hijau di main: `POST orders` masuk ke `order.create`,
 * `createOrder` memanggil `requirePermission(ctx.actor, "order.create")`, dan peran bawaan Dapur memang
 * tidak punya izin itu. Kasus K1-K4 mengunci jawaban itu supaya perbaikan layar tidak dibayar dengan
 * melonggarkan izinnya.
 *
 * Pertanyaan (1) — apakah layar Jual untuk Dapur disengaja — masih keputusan PM (`needs-decision`).
 * Karena itu K5 tidak memutuskan tampil atau tidaknya tab Jual: yang dikunci hanya hal yang benar pada
 * kedua jawaban, yaitu layar Jual tidak boleh menawarkan aksi yang pasti ditolak server (menambah item
 * ke keranjang, "Bayar", "Simpan, bayar nanti") kepada peran tanpa `order.create`. K5 merah di main
 * hari ini; K6 menjaga agar layar Jual akun Kasir tidak ikut hilang.
 *
 * Tidak ada kode produksi yang diubah.
 *
 * Jalankan dengan Node 24 dan Postgres sekali pakai (K1-K4 dilewati tanpa TEST_DATABASE_URL):
 *   docker run --rm -e POSTGRES_PASSWORD=uji -p 55432:5432 -d --name uji-688 postgres:16-alpine
 *   TEST_DATABASE_URL=postgres://postgres:uji@127.0.0.1:55432/uji688 npx vitest run tests/counter-dapur-sell-688.test.ts
 * K5 merah di origin/main 9f247bae (akun Dapur ditawari tile menu dan "Bayar"); K1-K4 dan K6 hijau.
 */
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { indexMenu } from "@/lib/counter/cart";
import { DEFAULT_SOUND_SETTINGS } from "@/lib/counter/sounds";
import { hashPassword } from "@/server/auth/password";
import { registerCounterDevice } from "./counter-device";
import { handleCounterRequest } from "@/server/counter/http";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { createMerchantAccount } from "@/server/onboarding/service";

vi.mock("server-only", () => ({}));

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const PASSWORD = "dapur-nostro-2026";
const NOON = new Date("2026-11-02T12:00:00+07:00");

// Answers are read loosely here; the assertions are the type check.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
interface Reply {
  data?: Loose;
  error?: { code: string; message: string; details?: Loose };
}

// ---------------------------------------------------------------- K1-K4: server

describe.skipIf(!testDatabaseUrl)("akun Dapur di Counter (#688)", () => {
  let db: Kysely<DB>;
  let merchantId: string;
  let deviceToken: string;
  let dapurSession: string;
  let kasirSession: string;
  let dapurRoleId: string;

  const call = async (method: string, route: string, opts: { body?: unknown; session?: string | null; device?: string | null } = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (opts.session) headers.authorization = `Bearer ${opts.session}`;
    if (opts.device !== null) headers["x-device-token"] = opts.device ?? deviceToken;
    if (method !== "GET") headers["idempotency-key"] = randomUUID();
    const response = await handleCounterRequest(
      db,
      new Request(`https://counter.servana.test/${route}`, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      }),
      route.split("?")[0].split("/"),
      { now: NOON, orderBaseUrl: "https://order.servana.test" },
    );
    return { status: response.status, body: (await response.json()) as Reply };
  };
  const login = async (email: string) => {
    const reply = await call("POST", "auth/login", { body: { email, password: PASSWORD }, device: deviceToken });
    if (reply.status !== 200) throw new Error(`login ${email}: ${reply.status} ${JSON.stringify(reply.body)}`);
    return reply.body.data.sessionToken as string;
  };
  const orderBody = () => ({ id: randomUUID(), channel: "takeaway", items: [{ id: randomUUID(), dishId: randomUUID(), qty: 1 }] });

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    const account = await createMerchantAccount(db, { businessName: "Nostro Dapur", fullName: "Andi Pemilik", email: "pemilik@dapur.test", password: PASSWORD });
    if (!account.ok) throw new Error("sign-up gagal");
    merchantId = account.merchantId;
    const store = await db.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow();
    dapurRoleId = (await db.selectFrom("roles").select("id").where("merchant_id", "=", merchantId).where("name", "=", "Dapur").executeTakeFirstOrThrow()).id;
    const kasirRoleId = (await db.selectFrom("roles").select("id").where("merchant_id", "=", merchantId).where("name", "=", "Kasir").executeTakeFirstOrThrow()).id;

    // Two people use one till: a Kasir opens the shift and sells, the cook works the kitchen board.
    for (const [email, name, roleId] of [["dewi@dapur.test", "Dewi Dapur", dapurRoleId], ["rina@dapur.test", "Rina Kasir", kasirRoleId]] as const) {
      const user = await db.insertInto("users").values({ email, full_name: name, password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
      await db.insertInto("memberships").values({ user_id: user.id, merchant_id: merchantId, role_id: roleId, status: "active" }).execute();
    }

    const registered = await registerCounterDevice(db, { merchantId, storeId: store.id, code: "POS-01", name: "Kasir depan" }, NOON);
    deviceToken = registered.deviceToken;
    dapurSession = await login("dewi@dapur.test");
    kasirSession = await login("rina@dapur.test");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("K1 hijau — akun Dapur bisa masuk Counter, dan izinnya memang tanpa order.create", async () => {
    const me = await call("GET", "me", { session: dapurSession });
    expect(me.status).toBe(200);
    expect(me.body.data.cashier).toMatchObject({ role: "Dapur", email: "dewi@dapur.test" });
    expect(me.body.data.cashier.permissions).toContain("counter.access");
    expect(me.body.data.cashier.permissions).not.toContain("order.create");
  });

  it("K2 hijau — pesanan baru dari akun Dapur ditolak server karena izin, bukan hanya disembunyikan di layar", async () => {
    const before = await db.selectFrom("orders").select("id").where("merchant_id", "=", merchantId).execute();
    const reply = await call("POST", "orders", { body: orderBody(), session: dapurSession });
    expect(reply.status).toBe(403);
    expect(reply.body.error).toMatchObject({ code: "forbidden" });
    expect(reply.body.error?.details).toMatchObject({ permission: "order.create" });
    expect(await db.selectFrom("orders").select("id").where("merchant_id", "=", merchantId).execute()).toHaveLength(before.length);
  });

  it("K3 hijau — batas seberang: payload yang sama dari akun Kasir tidak ditolak karena izin", async () => {
    const reply = await call("POST", "orders", { body: orderBody(), session: kasirSession });
    // Same payload, and the refusal names the shift instead of the permission: Kasir was let through.
    expect(reply.status).toBe(409);
    expect(reply.body.error).toMatchObject({ code: "invalid_state", details: { reason: "no_open_shift" } });
  });

  it("K4 hijau — tidak ada yang lain berubah: Dapur tetap membaca pesanan, dan peran bawaannya tepat empat izin", async () => {
    expect((await call("GET", "orders", { session: dapurSession })).status).toBe(200);
    const permissions = await db
      .selectFrom("role_permissions")
      .select("permission_code")
      .where("role_id", "=", dapurRoleId)
      .orderBy("permission_code")
      .execute();
    expect(permissions.map((p) => p.permission_code)).toEqual(["counter.access", "menu.availability", "menu.read", "order.kitchen"]);
  });
});

// ---------------------------------------------------------------- K5-K6: the sell screen

const sellScreen = vi.hoisted(() => ({
  counter: null as Record<string, unknown> | null,
}));

vi.mock("@/components/counter/CounterProvider", () => ({
  CounterProvider: ({ children }: { children: unknown }) => children,
  useCounter: () => sellScreen.counter,
}));

const { CounterApp } = await import("@/components/counter/CounterApp");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The same till the QA report used: an open shift, one dish on the menu, no cart yet. */
function counterFor(permissions: string[]) {
  const snapshot = {
    cashier: { membershipId: randomUUID(), name: "Dewi", role: "Dapur", email: "dewi@dapur.test", permissions },
    shift: {
      id: randomUUID(),
      status: "open",
      openedAt: "2026-11-02T01:00:00.000Z",
      openingCash: 100_000,
      expectedCash: 100_000,
      countedCash: null,
      cashDifference: null,
      orderCount: 0,
      salesTotal: 0,
      cashIn: 0,
      cashOut: 0,
      cashSales: 0,
      payments: [],
    },
    tables: [{ id: "t1", code: "M1", area: null, capacity: 4, session: null }],
    store: { id: "s1", code: "TBT", name: "Uji", timezone: "Asia/Jakarta", merchant: { id: "m1", name: "Uji", slug: "uji" } },
    device: { id: "d1", code: "POS-01", name: "Kasir depan" },
    channels: ["takeaway", "dine_in"],
    menu: {
      categories: [{ id: "c1", name: "Kopi", dishIds: ["d1"] }],
      dishes: [
        {
          id: "d1",
          name: "Kopi",
          kind: "dish",
          sku: null,
          taxCategoryId: null,
          imageUrl: null,
          trackStock: false,
          qtyOnHand: null,
          soldOut: false,
          price: { takeaway: 20_000, dine_in: 20_000 },
          available: { takeaway: true, dine_in: true },
          groups: [],
        },
      ],
    },
    pricing: {},
    paymentMethods: [{ code: "cash", name: "Tunai", type: "cash", needsReference: false }],
    edcTerminals: [],
    counterQris: { available: false },
    memberLookup: { available: true, codeAvailable: true, mode: "points" },
    whatsappReceipt: { available: true },
    printStations: { stations: [], heldStationIds: [] },
  };
  return {
    phase: "ready",
    snapshot,
    menu: indexMenu(snapshot as never),
    notices: [],
    online: true,
    live: "live",
    alerts: [],
    reservations: null,
    unseenOrders: [],
    serviceRequests: [],
    markOrdersSeen: vi.fn(),
    resolveServiceRequest: vi.fn(),
    reloadAll: vi.fn(),
    refresh: vi.fn(async () => undefined),
    syncPrints: vi.fn(async () => undefined),
    setOnline: vi.fn(),
    attempt: vi.fn(async (action: () => Promise<unknown>) => action()),
    notify: vi.fn(),
    client: { newId: () => randomUUID(), get: vi.fn(async () => []), send: vi.fn(async () => ({})) },
    sounds: DEFAULT_SOUND_SETTINGS,
    setSounds: vi.fn(),
    printJobs: [],
    previewEnabled: false,
    previewTickets: [],
    hasShell: false,
    storeVersion: 0,
    markReservation: vi.fn(async () => true),
    resolvePrint: vi.fn(async () => undefined),
    retryPrint: vi.fn(async () => undefined),
    printNow: vi.fn(async () => undefined),
    late: { count: 0, jobIds: [], oldestCreatedAt: null },
    printLate: vi.fn(async () => 0),
    heartbeat: null,
    setPreviewEnabled: vi.fn(),
    clearPreview: vi.fn(),
    signIn: vi.fn(async () => undefined),
    signOut: vi.fn(async () => undefined),
    pair: vi.fn(async () => undefined),
  };
}

describe("layar Jual untuk peran tanpa order.create (#688)", () => {
  let root: Root | null = null;
  let host: HTMLElement;

  const render = async (permissions: string[]) => {
    sellScreen.counter = counterFor(permissions);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(CounterApp));
    });
    return {
      dish: () => host.querySelector<HTMLButtonElement>('button[aria-label^="Kopi,"]'),
      pay: () => [...host.querySelectorAll("button")].find((b) => /^Bayar|^Simpan, bayar nanti/.test(b.textContent?.trim() ?? "")) ?? null,
    };
  };

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  it("K5 akun Dapur tidak ditawari membuat pesanan: tile menu tidak menambah ke keranjang, Bayar tidak bisa ditekan", async () => {
    const screen = await render(["menu.read", "menu.availability", "counter.access", "order.kitchen"]);
    const dish = screen.dish();
    // Either the Jual tab is not offered at all (dish is absent) or it may not take an order.
    // The dish is not sold out in this fixture, so a disabled tile can only come from the missing permission.
    expect(dish === null || (dish.disabled && !/habis|tidak dijual/i.test(dish.getAttribute("aria-label") ?? ""))).toBe(true);
    // Absent (tab dropped) or disabled (tile and action gated): both fixes are accepted.
    expect(screen.pay()?.disabled ?? true).toBe(true);
  });

  it("K6 layar Jual akun Kasir tetap bisa menjual", async () => {
    const screen = await render(["menu.read", "menu.availability", "counter.access", "order.create", "order.cancel", "payment.take", "table.manage", "shift.manage"]);
    expect(screen.dish()?.disabled).toBe(false);
    expect(screen.pay()).not.toBeNull();
  });
});
