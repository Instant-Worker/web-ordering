/**
 * Kasus uji #623 — riwayat pesanan mencatat siapa menempelkan nomor HP.
 *
 * Yang sudah ada di origin/main (2a740689): setiap nomor yang ditempel kasir menulis baris
 * `counter_customer_number_events` berisi `source`, `phone_masked`, `previous_phone_masked`,
 * `membership_id`, `device_id` (member-events.ts, migrasi 0098+0099). Yang belum ada: tidak satu pun
 * pembaca. `getStudioOrder` (`src/server/reports/orders.ts`) hanya mengembalikan `history` dari
 * `order_status_history`, jadi halaman detail pesanan tidak bisa menyebut siapa yang menempelkan nomor.
 *
 * Kontrak yang dikunci di sini: detail pesanan Studio mengembalikan `numberEvents`, urut lama → baru,
 * satu baris per nomor yang ditempel/diganti, dengan nomor tersamar, nama staf, dan kode perangkat.
 *
 * Jalankan (Node 24 + Postgres sekali pakai):
 *   export PATH=/root/.nvm/versions/node/v24.22.2/bin:$PATH
 *   TEST_DATABASE_URL=postgres://qa:qa@127.0.0.1:33918/qa623 npx vitest run tests/counter-number-history-623.test.ts
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { hashPassword } from "@/server/auth/password";
import { registerCounterDevice } from "@/server/counter/auth";
import { handleCounterRequest } from "@/server/counter/http";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { getStudioOrder } from "@/server/reports/orders";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const NOON = new Date("2026-10-17T12:00:00+07:00");
const later = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);
const PASSWORD = "kasir-nostro-2026";
const OLD_PHONE = "0812 3456 7890";
const NEW_PHONE = "0878 1111 2222";
const OLD_MASKED = "+62 812-****-7890";
const NEW_MASKED = "+62 878-****-2222";

/** The shape the detail page needs: one line per number the till put on the order. */
interface NumberEventRow {
  source: string;
  phoneMasked: string;
  previousPhoneMasked: string | null;
  actorName: string;
  deviceCode: string;
  at: Date;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
interface Reply {
  status: number;
  body: { data?: Loose; error?: { code: string; message: string; details: Loose } };
}

describe.skipIf(!testDatabaseUrl)("riwayat nomor HP di detail pesanan (#623)", () => {
  let db: Kysely<DB>;
  let deviceToken = "";
  let session = "";
  let dish = "";
  const scope = { merchantId: MERCHANT, storeIds: null };

  const call = async (method: string, route: string, opts: { body?: unknown; now?: Date } = {}): Promise<Reply> => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken, authorization: `Bearer ${session}` };
    if (method !== "GET") headers["idempotency-key"] = randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const response = await handleCounterRequest(db, request, route.split("?")[0].split("/"), { now: opts.now ?? NOON });
    return { status: response.status, body: await response.json() };
  };
  const data = (reply: Reply) => {
    if (reply.status !== 200) throw new Error(`HTTP ${reply.status}: ${JSON.stringify(reply.body.error)}`);
    return reply.body.data;
  };

  /** An order the cashier typed a number into at the till: `order_create` writes the first row. */
  const newOrder = async (now: Date, customerPhone?: string) => {
    const id = randomUUID();
    data(
      await call("POST", "orders", {
        body: { id, channel: "takeaway", printKitchen: false, customerPhone, items: [{ id: randomUUID(), dishId: dish, qty: 1 }] },
        now,
      }),
    );
    return id;
  };

  const detail = async (orderId: string) =>
    (await getStudioOrder(db, scope, orderId)) as unknown as { history: { toStatus: string }[]; numberEvents: NumberEventRow[] } | null;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    dish = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Nasi Goreng", base_price: 30_000 }).returning("id").executeTakeFirstOrThrow()).id;
    const roleId = (await db.insertInto("roles").values({ merchant_id: MERCHANT, name: "Kasir uji" }).returning("id").executeTakeFirstOrThrow()).id;
    await db
      .insertInto("role_permissions")
      .values(["counter.access", "order.create", "shift.manage", "payment.take"].map((code) => ({ role_id: roleId, permission_code: code })))
      .execute();
    const user = await db
      .insertInto("users")
      .values({ email: "rina@nostro.test", full_name: "Rina Kasir", password_hash: await hashPassword(PASSWORD) })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: roleId, status: "active" }).execute();

    const device = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "KASIR-559", name: "Kasir depan" }, later(-300));
    const pair = await handleCounterRequest(
      db,
      new Request("http://counter.test/api/counter/v1/devices/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pairingCode: device.pairingCode }),
      }),
      ["devices", "pair"],
      { now: later(-240) },
    );
    deviceToken = (await pair.json()).data.deviceToken;
    const login = await handleCounterRequest(
      db,
      new Request("http://counter.test/api/counter/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-device-token": deviceToken },
        body: JSON.stringify({ email: "rina@nostro.test", password: PASSWORD }),
      }),
      ["auth", "login"],
      { now: later(-200) },
    );
    session = (await login.json()).data.sessionToken;
    data(await call("POST", "shifts", { body: { id: randomUUID(), openingCash: 100_000 }, now: later(-180) }));
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("K1 menampilkan satu baris untuk nomor yang ditempel kasir: nomor tersamar, nama staf, kode perangkat", async () => {
    const orderId = await newOrder(later(1), OLD_PHONE);
    const order = (await detail(orderId))!;
    expect(order.numberEvents).toHaveLength(1);
    expect(order.numberEvents[0]).toMatchObject({
      source: "order_create",
      phoneMasked: OLD_MASKED,
      previousPhoneMasked: null,
      actorName: "Rina Kasir",
      deviceCode: "KASIR-559",
    });
  });

  it("K2 nomor pengganti jadi baris kedua dengan nomor lama tersamar, dan nomor utuh tidak pernah keluar", async () => {
    const orderId = await newOrder(later(2), OLD_PHONE);
    data(await call("POST", `orders/${orderId}/customer-phone`, { body: { phone: NEW_PHONE, replace: true }, now: later(3) }));
    const order = (await detail(orderId))!;
    expect(order.numberEvents.map((e) => [e.source, e.previousPhoneMasked, e.phoneMasked])).toEqual([
      ["order_create", null, OLD_MASKED],
      ["lookup", OLD_MASKED, NEW_MASKED],
    ]);
    const shown = JSON.stringify(order.numberEvents);
    for (const full of ["081234567890", "6281234567890", "087811112222", "628781111222"]) expect(shown).not.toContain(full);
  });

  it("K3 pesanan tanpa nomor tidak punya baris nomor (array kosong, bukan null)", async () => {
    const orderId = await newOrder(later(4));
    const order = (await detail(orderId))!;
    expect(order.numberEvents).toEqual([]);
  });

  it("K4 memasang nomor tidak mengubah riwayat status pesanan", async () => {
    const orderId = await newOrder(later(5));
    const before = (await detail(orderId))!.history;
    data(await call("POST", `orders/${orderId}/customer-phone`, { body: { phone: OLD_PHONE }, now: later(6) }));
    const after = (await detail(orderId))!;
    expect(after.history).toEqual(before);
    expect(after.numberEvents.map((e) => [e.source, e.phoneMasked])).toEqual([["lookup", OLD_MASKED]]);
  });
});
