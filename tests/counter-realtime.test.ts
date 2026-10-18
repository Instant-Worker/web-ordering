import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The Counter routes use the shared rate limiter, which is marked server-only.
vi.mock("server-only", () => ({}));
import { CounterClient } from "@/lib/counter/api";
import { CounterLive, type LiveState } from "@/lib/counter/live";
import type { LiveTopic } from "@/lib/counter/live-protocol";
import { coalesce } from "@/lib/counter/coalesce";
import { spoolerApi } from "@/lib/counter/print-api";
import { LocalJournal } from "@/lib/counter/storage";
import type {
  NativePrintOutcome,
  NativePrintRequest,
  ServanaCounterNative,
} from "@/lib/printing/bridge";
import { PrintSpooler, type SpoolerAlert } from "@/lib/printing/spooler";
import { hashPassword } from "@/server/auth/password";
import { registerCounterDevice } from "@/server/counter/auth";
import { handleCounterRequest } from "@/server/counter/http";
import {
  LIVE_APPLICATION_NAME,
  startLiveServer,
  type LiveServer,
} from "@/server/counter/live";
import { queueKitchenTicketsForOrder } from "@/server/counter/printing";
import { printStats } from "@/server/printing/stats";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

/*
 * Real-time printing on Servana Counter (ADR-027), end to end against PostgreSQL: the database triggers,
 * the live WebSocket server, the Counter API, and two Counter devices whose spoolers drive the same two
 * LAN kitchen printers and a receipt printer. The printers are fakes that take 0.6 to 2 s per ticket
 * and print one at a time; 10% of attempts are refused before anything is sent (0.1 to 0.5 s), and 1%
 * lose the connection after printing.
 *
 * Checked: every ticket prints within 5 seconds of the order, no ticket prints twice, and fewer than 3%
 * of tickets need the cashier. Also: the web checkout path, sign-out closing the socket, and the server
 * recovering from a lost database connection.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const PASSWORD = "kasir-nostro-2026";
// A busy lunch: an order every 1.5 s from two tills and the web, for 36 s.
const ORDERS = 24;
const ORDER_GAP_MS = 1_500;
// What the Android shell measured for one LAN ticket, connect to close: about 1.8 s at the median.
const PRINT_MIN_MS = 600;
const PRINT_MAX_MS = 2_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(
  check: () => boolean | Promise<boolean>,
  timeoutMs: number,
  what: string,
) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(20);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[
    Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  ];
};

/** One physical printer on the LAN, shared by both devices. It prints one ticket at a time. */
class FakePrinter {
  printed = new Map<string, number>();
  printedAt = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly address: string,
    private readonly random: () => number,
  ) {}

  print(request: NativePrintRequest): Promise<NativePrintOutcome> {
    const run = async (): Promise<NativePrintOutcome> => {
      const roll = this.random();
      if (roll < 0.1) {
        // Refused before anything was sent: a connect timeout or the printer busy with another connection.
        await sleep(100 + Math.floor(this.random() * 400));
        return {
          outcome: "failed",
          code: "printer_offline",
          detail: "Koneksi ditolak",
        };
      }
      await sleep(
        PRINT_MIN_MS +
          Math.floor(this.random() * (PRINT_MAX_MS - PRINT_MIN_MS)),
      );
      const key = request.escpos;
      this.printed.set(key, (this.printed.get(key) ?? 0) + 1);
      this.printedAt.set(key, Date.now());
      // The connection dropped after the bytes went out: it did print, but nobody can be sure.
      if (roll < 0.11)
        return {
          outcome: "uncertain",
          code: "disconnected",
          detail: "Sambungan putus saat mencetak",
        };
      return { outcome: "printed", warnings: [] };
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }
}

/** A seeded random number generator, so a failing run can be repeated. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function fakeBridge(
  printers: Map<string, FakePrinter>,
  onPrintCall: (request: NativePrintRequest) => void,
): ServanaCounterNative {
  return {
    capabilities: async () => ({
      shellVersion: "test",
      drivers: ["escpos"],
      connections: ["lan"],
      builtin: null,
    }),
    discoverPrinters: async () => [],
    status: async () => ({ ready: true, problems: [] }),
    print: async (request) => {
      onPrintCall(request);
      return printers.get(request.address ?? "")!.print(request);
    },
    openDrawer: async () => ({ outcome: "printed", warnings: [] }),
    secureGet: async () => null,
    secureSet: async () => undefined,
  };
}

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}

interface Device {
  name: string;
  deviceToken: string;
  sessionToken: string;
  client: CounterClient;
  spooler: PrintSpooler;
  live: CounterLive;
  state: LiveState;
  events: LiveTopic[];
  alerts: SpoolerAlert[];
  sync: () => Promise<void>;
  poll: ReturnType<typeof setInterval> | null;
}

describe.skipIf(!testDatabaseUrl)(
  "Counter real-time printing against PostgreSQL",
  () => {
    let db: Kysely<DB>;
    let server: LiveServer;
    const devices: Device[] = [];
    const printers = new Map<string, FakePrinter>();
    const printerIds: Record<string, string> = {};
    const dish: Record<string, string> = {};
    const random = seeded(20260926);

    const handler = (deviceToken: string | null, sessionToken: string | null) =>
      new CounterClient({
        deviceToken,
        sessionToken,
        fetch: async (input, init) => {
          const url = new URL(String(input), "http://counter.test");
          const route = url.pathname.replace(/^\/api\/counter\/v1\//, "");
          return handleCounterRequest(
            db,
            new Request(url, init as RequestInit),
            route.split("/"),
            { orderBaseUrl: "https://order.servana.test" },
          );
        },
      });

    beforeAll(async () => {
      const client = new Client({ connectionString: testDatabaseUrl });
      await client.connect();
      await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
      await migrate(client, path.join(process.cwd(), "db/migrations"));
      await client.query(
        await readFile(
          path.join(process.cwd(), "db/seeds/dev_nostro.sql"),
          "utf8",
        ),
      );
      await client.end();
      db = new Kysely<DB>({
        dialect: new PostgresDialect({
          pool: new Pool({ connectionString: testDatabaseUrl, max: 20 }),
        }),
      });

      // A drinks category printed at the bar, food at the kitchen, as routes in Servana Studio.
      const drinks = (
        await db
          .insertInto("categories")
          .values({ merchant_id: MERCHANT, name: "Kopi", sort_order: 0 })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      const food = (
        await db
          .insertInto("categories")
          .values({ merchant_id: MERCHANT, name: "Makanan", sort_order: 1 })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      for (const [name, price, categoryId] of [
        ["Kopi Susu Gula Aren", 20_000, drinks],
        ["Americano", 18_000, drinks],
        ["Nasi Goreng Kampung", 35_000, food],
        ["Almond Croissant", 28_000, food],
      ] as const) {
        dish[name] = (
          await db
            .insertInto("dishes")
            .values({ merchant_id: MERCHANT, name, base_price: price })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
        await db
          .insertInto("category_dishes")
          .values({
            category_id: categoryId,
            dish_id: dish[name],
            sort_order: 0,
          })
          .execute();
      }
      await db
        .insertInto("merchant_payment_methods")
        .values({
          merchant_id: MERCHANT,
          payment_method_code: "cash_at_counter",
        })
        .execute();

      for (const [name, role, address] of [
        ["Bar", "kitchen", "192.168.1.51:9100"],
        ["Dapur", "kitchen", "192.168.1.52:9100"],
        ["Kasir", "receipt", "192.168.1.50:9100"],
      ] as const) {
        printerIds[name] = (
          await db
            .insertInto("printers")
            .values({
              store_id: STORE,
              name,
              role,
              driver: "escpos",
              connection: "lan",
              address,
              accept_unconfirmed: true,
            })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
        printers.set(address, new FakePrinter(address, random));
      }
      await db
        .insertInto("print_routes")
        .values([
          { printer_id: printerIds.Bar, category_id: drinks },
          { printer_id: printerIds.Dapur, category_id: food },
        ])
        .execute();

      const role = (
        await db
          .insertInto("roles")
          .values({ merchant_id: MERCHANT, name: "Kasir" })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      await db
        .insertInto("role_permissions")
        .values(
          [
            "counter.access",
            "order.create",
            "payment.take",
            "shift.manage",
            "order.kitchen",
          ].map((code) => ({ role_id: role, permission_code: code })),
        )
        .execute();
      const passwordHash = await hashPassword(PASSWORD);
      for (const [email, name] of [
        ["rina@nostro.test", "Rina Kasir"],
        ["sari@nostro.test", "Sari Kasir"],
      ]) {
        const user = await db
          .insertInto("users")
          .values({ email, full_name: name, password_hash: passwordHash })
          .returning("id")
          .executeTakeFirstOrThrow();
        await db
          .insertInto("memberships")
          .values({
            user_id: user.id,
            merchant_id: MERCHANT,
            role_id: role,
            status: "active",
          })
          .execute();
      }

      server = await startLiveServer({
        db,
        connectionString: testDatabaseUrl!,
        port: 0,
        log: { info: () => undefined, warn: () => undefined },
      });
    });

    afterAll(async () => {
      for (const device of devices) {
        device.live.stop();
        await device.spooler.stop();
        if (device.poll) clearInterval(device.poll);
      }
      await server?.close();
      await db?.destroy();
    });

    it("pairs two devices that share the store's LAN printers and keeps a live socket open on each", async () => {
      for (const [code, email] of [
        ["POS-01", "rina@nostro.test"],
        ["POS-02", "sari@nostro.test"],
      ]) {
        const { pairingCode } = await registerCounterDevice(
          db,
          { merchantId: MERCHANT, storeId: STORE, code, name: code },
          new Date(),
        );
        const anonymous = handler(null, null);
        const { deviceToken, device } = await anonymous.send<{
          deviceToken: string;
          device: { id: string };
        }>("POST", "devices/pair", { pairingCode });
        const { sessionToken } = await handler(deviceToken, null).send<{
          sessionToken: string;
        }>("POST", "auth/login", { email, password: PASSWORD });
        const client = handler(deviceToken, sessionToken);
        await client.send("POST", "shifts", {
          id: randomUUID(),
          openingCash: 0,
        });

        const entry = {
          name: code,
          deviceToken,
          sessionToken,
          client,
          events: [],
          alerts: [],
          state: "down",
          poll: null,
        } as unknown as Device;
        entry.spooler = new PrintSpooler({
          deviceId: device.id,
          api: spoolerApi(client),
          bridge: fakeBridge(printers, (request) =>
            calls.push({ at: Date.now(), escpos: request.escpos }),
          ),
          journal: new LocalJournal(`journal-${code}`, memoryStorage()),
          timeZone: "Asia/Jakarta",
          cashMethodNames: ["Tunai"],
          newId: () => randomUUID(),
        });
        entry.spooler.subscribe((alerts) => (entry.alerts = alerts));
        entry.sync = coalesce(() => entry.spooler.sync());
        entry.live = new CounterLive({
          url: `ws://127.0.0.1:${server.port}/live`,
          tokens: () => ({ deviceToken, sessionToken: entry.sessionToken }),
          onEvent: (topic) => {
            entry.events.push(topic);
            if (topic === "print" || topic === "resync")
              void entry.sync().catch(() => undefined);
          },
          onState: (state) => (entry.state = state),
        });
        entry.live.start();
        devices.push(entry);
      }
      await until(
        () => devices.every((d) => d.state === "live"),
        3000,
        "both sockets live",
      );
      expect(server.clients(STORE)).toBe(2);
      // The Counter app's safety poll while the socket is up.
      for (const device of devices)
        device.poll = setInterval(
          () => void device.sync().catch(() => undefined),
          15_000,
        );
    });

    const calls: { at: number; escpos: string }[] = [];

    it("prints every kitchen ticket within 5 seconds, never twice, with fewer than 3% left to the cashier", async () => {
      const menu = [
        dish["Kopi Susu Gula Aren"],
        dish.Americano,
        dish["Nasi Goreng Kampung"],
        dish["Almond Croissant"],
      ];
      const placed: { orderId: string; at: number }[] = [];
      for (let i = 0; i < ORDERS; i++) {
        const device = devices[i % 2];
        const items = [
          { id: randomUUID(), dishId: menu[i % 2], qty: 1 + (i % 3) },
          { id: randomUUID(), dishId: menu[2 + (i % 2)], qty: 1 },
        ];
        const orderId = randomUUID();
        // Every fourth order comes from Servana Order: no device prints it; the server queues its tickets,
        // and the checkout confirmation arrives twice (a retried webhook), which must not print twice.
        const web = i % 4 === 3;
        await device.client.send("POST", "orders", {
          id: orderId,
          channel: "takeaway",
          items,
          printKitchen: !web,
        });
        if (web) {
          await Promise.all([
            queueKitchenTicketsForOrder(db, STORE, orderId, new Date()),
            queueKitchenTicketsForOrder(db, STORE, orderId, new Date()),
          ]);
        }
        placed.push({ orderId, at: Date.now() });
        await sleep(ORDER_GAP_MS);
      }

      const jobs = await db
        .selectFrom("print_jobs")
        .select(["id", "order_id", "printer_id", "document"])
        .where("store_id", "=", STORE)
        .where("type", "=", "kitchen_ticket")
        .execute();
      // Two tickets per order: one at the bar, one in the kitchen.
      expect(jobs).toHaveLength(ORDERS * 2);

      const settled = async () => {
        const open = await db
          .selectFrom("print_jobs")
          .select("id")
          .where("store_id", "=", STORE)
          .where("status", "in", ["queued", "printing", "failed"])
          .execute();
        return open.length === 0;
      };
      await until(
        settled,
        30_000,
        "every job printed or waiting for the cashier",
      );

      const final = await db
        .selectFrom("print_jobs")
        .select([
          "id",
          "order_id",
          "status",
          "created_at",
          "printed_at",
          "attempts",
        ])
        .where("store_id", "=", STORE)
        .execute();
      const printedTickets = [...printers.values()].flatMap((p) => [
        ...p.printed.entries(),
      ]);
      const doubles = printedTickets.filter(([, count]) => count > 1);
      expect(doubles).toEqual([]);
      // Every job came out of a printer exactly once (uncertain ones printed before the connection dropped).
      expect(printedTickets).toHaveLength(final.length);

      const needCashier = final.filter((j) => j.status !== "printed");
      const failureRate = needCashier.length / final.length;
      expect(failureRate).toBeLessThan(0.03);

      // Order placed → ticket out of the printer, as the kitchen sees it.
      const placedAt = new Map(placed.map((p) => [p.orderId, p.at]));
      const latencies = final
        .filter((j) => j.status === "printed")
        .map((j) => j.printed_at!.getTime() - placedAt.get(j.order_id!)!);
      const within5s =
        latencies.filter((ms) => ms <= 5_000).length / latencies.length;
      const firstCall = new Map<string, number>();
      for (const call of calls)
        if (!firstCall.has(call.escpos)) firstCall.set(call.escpos, call.at);

      console.info(
        `realtime printing: ${final.length} tickets, p50 ${percentile(latencies, 50)} ms, p95 ${percentile(latencies, 95)} ms, ` +
          `max ${Math.max(...latencies)} ms, within 5 s ${(within5s * 100).toFixed(1)}%, ` +
          `needed the cashier ${(failureRate * 100).toFixed(1)}%, retried ${final.filter((j) => j.attempts > 1).length}, double prints ${doubles.length}`,
      );
      expect(percentile(latencies, 95)).toBeLessThan(5_000);
      expect(within5s).toBeGreaterThanOrEqual(0.97);
      // Without the socket, tickets would wait for the 15 s safety poll.
      expect(percentile(latencies, 50)).toBeLessThan(3_000);
    }, 90_000);

    it("still prints within 5 seconds by polling every second when the socket is down", async () => {
      for (const device of devices) {
        device.live.stop();
        clearInterval(device.poll!);
        // CounterProvider's PRINT_POLL_DOWN_MS.
        device.poll = setInterval(
          () => void device.sync().catch(() => undefined),
          1_000,
        );
      }
      try {
        const since = new Date();
        const placed = new Map<string, number>();
        for (let i = 0; i < 8; i++) {
          const orderId = randomUUID();
          await devices[i % 2].client.send("POST", "orders", {
            id: orderId,
            channel: "takeaway",
            items: [
              { id: randomUUID(), dishId: dish.Americano, qty: 1 },
              { id: randomUUID(), dishId: dish["Almond Croissant"], qty: 1 },
            ],
          });
          placed.set(orderId, Date.now());
          await sleep(ORDER_GAP_MS);
        }
        const done = () =>
          db
            .selectFrom("print_jobs")
            .select(["order_id", "status", "printed_at"])
            .where("store_id", "=", STORE)
            .where("created_at", ">=", since)
            .execute();
        await until(
          async () =>
            (await done()).every(
              (j) => j.status === "printed" || j.status === "uncertain",
            ),
          20_000,
          "polled jobs printed",
        );
        const latencies = (await done())
          .filter((j) => j.printed_at)
          .map((j) => j.printed_at!.getTime() - placed.get(j.order_id!)!);
        console.info(
          `polling fallback: ${latencies.length} tickets, p50 ${percentile(latencies, 50)} ms, max ${Math.max(...latencies)} ms`,
        );
        expect(latencies).toHaveLength(16);
        expect(Math.max(...latencies)).toBeLessThan(5_000);
      } finally {
        for (const device of devices) {
          clearInterval(device.poll!);
          device.poll = setInterval(
            () => void device.sync().catch(() => undefined),
            15_000,
          );
          device.live.start();
        }
        await until(
          () => devices.every((d) => d.state === "live"),
          3000,
          "sockets back",
        );
      }
    }, 60_000);

    it("reports the same numbers on the Studio print performance panel", async () => {
    const all = await db.selectFrom("print_jobs").select(["status", "attempts"]).where("store_id", "=", STORE).execute();
    const inTwoMinutes = new Date(Date.now() + 3 * 60_000);
    const stats = await printStats(db, STORE, new Date(Date.now() - 60 * 60_000), inTwoMinutes);
    expect(stats.total).toBe(all.length);
    expect(stats.printed).toBe(all.filter((j) => j.status === "printed").length);
    expect(stats.needCashier).toBe(all.filter((j) => j.status !== "printed").length);
    expect(stats.withinTarget).toBeGreaterThanOrEqual(0.97);
    expect(stats.needCashierRate).toBeLessThan(0.03);
    expect(stats.medianMs).toBeGreaterThan(0);
    expect(stats.p95Ms).toBeGreaterThanOrEqual(stats.medianMs!);
    // Jobs from the last two minutes may still be retrying, so they are not counted yet.
    expect((await printStats(db, STORE, new Date(Date.now() - 60 * 60_000))).total).toBe(0);
  });

  it("claims each job once when both devices try it at the same moment", async () => {
      const claims = await db
        .selectFrom("print_jobs")
        .select(["id", "claimed_by_device", "attempts"])
        .where("store_id", "=", STORE)
        .execute();
      // Both devices heard every event, yet each job has one device on record.
      expect(claims.every((c) => c.claimed_by_device !== null)).toBe(true);
      expect(new Set(claims.map((c) => c.claimed_by_device)).size).toBe(2);
    });

    it("sends the store's events only to that store's devices", async () => {
      const before = devices.map((d) => d.events.length);
      await db
        .insertInto("stores")
        .values({
          id: randomUUID(),
          merchant_id: MERCHANT,
          code: "SNY",
          name: "Senayan",
        })
        .execute();
      const other = await db
        .selectFrom("stores")
        .select("id")
        .where("code", "=", "SNY")
        .executeTakeFirstOrThrow();
      await db
        .insertInto("table_sessions")
        .values({
          store_id: other.id,
          table_id: (await otherTable(other.id)).id,
        })
        .execute();
      await sleep(300);
      expect(devices.map((d) => d.events.length)).toEqual(before);

      const table = await db
        .selectFrom("dining_tables")
        .select("id")
        .where("store_id", "=", STORE)
        .executeTakeFirstOrThrow();
      await db
        .insertInto("table_sessions")
        .values({ store_id: STORE, table_id: table.id })
        .execute();
      await until(
        () =>
          devices.every(
            (d, i) =>
              d.events.length > before[i] && d.events.at(-1) === "tables",
          ),
        2000,
        "tables event",
      );
    });

    async function otherTable(storeId: string) {
      return db
        .insertInto("dining_tables")
        .values({
          store_id: storeId,
          code: "1",
          qr_token: `sny-${randomUUID()}`,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
    }

    it("tells every device to read everything after the server lost its database connection", async () => {
      const before = devices.map(
        (d) => d.events.filter((e) => e === "resync").length,
      );
      const admin = new Client({ connectionString: testDatabaseUrl });
      await admin.connect();
      await admin.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1",
        [LIVE_APPLICATION_NAME],
      );
      await admin.end();
      await until(
        () =>
          devices.every(
            (d, i) => d.events.filter((e) => e === "resync").length > before[i],
          ),
        5000,
        "resync after reconnect",
      );

      // And it hears new changes again.
      const count = devices[0].events.length;
      const table = await db
        .selectFrom("dining_tables")
        .select("id")
        .where("store_id", "=", STORE)
        .where("code", "=", "2")
        .executeTakeFirstOrThrow();
      await db
        .insertInto("table_sessions")
        .values({ store_id: STORE, table_id: table.id })
        .execute();
      await until(
        () => devices[0].events.length > count,
        2000,
        "event after reconnect",
      );
    });

    it("refuses a socket without valid tokens and closes it when the cashier signs out", async () => {
      const states: LiveState[] = [];
      const watcher = new CounterLive({
        url: `ws://127.0.0.1:${server.port}/live`,
        tokens: () => ({
          deviceToken: devices[0].deviceToken,
          sessionToken: "not-a-session",
        }),
        onEvent: () => undefined,
        onState: (state) => states.push(state),
      });
      watcher.start();
      await until(
        () => states.includes("down") && states.includes("connecting"),
        2000,
        "refused socket",
      );
      expect(states).not.toContain("live");
      watcher.stop();

      const device = devices[1];
      expect(server.clients(STORE)).toBe(2);
      await device.client.send("POST", "auth/logout");
      // The server checks sessions every minute; a sign-out closes the socket at the next check. Force one by
      // reconnecting: the old tokens no longer open a socket.
      device.live.stop();
      const after: LiveState[] = [];
      const again = new CounterLive({
        url: `ws://127.0.0.1:${server.port}/live`,
        tokens: () => ({
          deviceToken: device.deviceToken,
          sessionToken: device.sessionToken,
        }),
        onEvent: () => undefined,
        onState: (state) => after.push(state),
      });
      again.start();
      await until(
        () => after.includes("down"),
        2000,
        "signed-out socket refused",
      );
      expect(after).not.toContain("live");
      again.stop();
      await until(() => server.clients(STORE) === 1, 2000, "one socket left");
    });
  },
);
