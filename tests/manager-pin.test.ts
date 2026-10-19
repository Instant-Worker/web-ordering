import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { hashPassword } from "@/server/auth/password";
import { NO_MANAGER_PIN_MESSAGE, OFFLINE_APPROVAL_MESSAGE } from "@/server/counter/approvals";
import { registerCounterDevice } from "@/server/counter/auth";
import { handleCounterRequest } from "@/server/counter/http";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { PIN_LOCK_MS, setOwnPin } from "@/server/staff/pin";
import { STARTER_ROLES } from "@/server/staff/roles";
import { clearMemberPin } from "@/server/staff/staff";

/*
 * Manager PIN approvals on Counter (#158, ADR-057): a cashier without the permission voids an item the
 * kitchen already has, cancels, or discounts only with a manager's PIN entered on the device. Each
 * approval is single use, short lived and bound to the device, cashier, order and exact change.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const NOON = new Date("2026-10-17T12:00:00+07:00");
const later = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);
const PASSWORD = "kasir-nostro-2026";
const BUDI_PIN = "246813";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
interface Reply {
  status: number;
  body: { data?: Loose; error?: { code: string; message: string; details: Loose } };
}

describe.skipIf(!testDatabaseUrl)("manager PIN approvals against PostgreSQL", () => {
  let db: Kysely<DB>;
  const member: Record<string, string> = {};
  const dish: Record<string, string> = {};
  let deviceToken = "";
  let rina = "";
  let andi = "";
  let budi = "";
  /** A cashier on the starter Kasir role: `order.cancel`, no `order.void` (#363). */
  let dewi = "";

  const call = async (method: string, route: string, opts: { body?: unknown; session?: string; now?: Date } = {}): Promise<Reply> => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken };
    headers.authorization = `Bearer ${opts.session ?? rina}`;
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

  /** A takeaway order of one Nasi Goreng and one Es Teh; `sent` marks both as gone to the kitchen. */
  const newOrder = async (sent: boolean) => {
    const id = randomUUID();
    const order = data(
      await call("POST", "orders", {
        body: { id, channel: "takeaway", items: [{ id: randomUUID(), dishId: dish.nasi, qty: 1 }, { id: randomUUID(), dishId: dish.teh, qty: 1 }], printKitchen: false },
      }),
    ).order;
    if (sent) await db.updateTable("order_items").set({ kitchen_printed_at: NOON, kitchen_sent_at: NOON }).where("order_id", "=", id).execute();
    return { id, items: order.items.map((item: { id: string }) => item.id) as string[] };
  };
  const approve = (body: Record<string, unknown>, now?: Date) =>
    call("POST", "approvals", { body: { managerId: member.budi, pin: BUDI_PIN, reason: "Tamu batal", ...body }, now });
  const attempts = () =>
    db.selectFrom("manager_pin_attempts").select(["outcome", "manager_id", "requested_by"]).orderBy("id").execute();

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    for (const [key, name, price] of [["nasi", "Nasi Goreng", 30_000], ["teh", "Es Teh", 8_000]] as const) {
      dish[key] = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name, base_price: price }).returning("id").executeTakeFirstOrThrow()).id;
    }
    const kemang = await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "KMG", name: "Nostro Cafe Kemang" }).returning("id").executeTakeFirstOrThrow();

    const role = async (name: string, codes: string[]) => {
      const id = (await db.insertInto("roles").values({ merchant_id: MERCHANT, name }).returning("id").executeTakeFirstOrThrow()).id;
      await db.insertInto("role_permissions").values(codes.map((code) => ({ role_id: id, permission_code: code }))).execute();
      return id;
    };
    const kasir = await role("Kasir", ["counter.access", "order.create", "shift.manage"]);
    const manajer = await role("Manajer toko", ["counter.access", "order.create", "order.void", "order.cancel", "order.discount"]);
    const kasirBawaan = await role("Kasir bawaan", [...STARTER_ROLES.find((r) => r.name === "Kasir")!.permissions]);
    const hash = await hashPassword(PASSWORD);
    for (const [key, roleId] of [["rina", kasir], ["andi", kasir], ["budi", manajer], ["sari", manajer], ["kemang", manajer], ["owner", OWNER_ROLE], ["dewi", kasirBawaan]] as const) {
      const user = await db.insertInto("users").values({ email: `${key}@nostro.test`, full_name: key, password_hash: hash }).returning("id").executeTakeFirstOrThrow();
      member[key] = (await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: roleId, status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    }
    // A manager who works only at Kemang cannot approve at Tebet.
    await db.insertInto("membership_stores").values({ membership_id: member.kemang, merchant_id: MERCHANT, store_id: kemang.id }).execute();
    await setOwnPin(db, { merchantId: MERCHANT, membershipId: member.budi }, BUDI_PIN, BUDI_PIN);
    await setOwnPin(db, { merchantId: MERCHANT, membershipId: member.kemang }, "135792", "135792");

    const device = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-01", name: "Kasir depan" }, later(-300));
    const pair = await handleCounterRequest(
      db,
      new Request("http://counter.test/api/counter/v1/devices/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pairingCode: device.pairingCode }) }),
      ["devices", "pair"],
      { now: later(-240) },
    );
    deviceToken = (await pair.json()).data.deviceToken;
    const login = async (email: string) => {
      const response = await handleCounterRequest(
        db,
        new Request("http://counter.test/api/counter/v1/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json", "x-device-token": deviceToken },
          body: JSON.stringify({ email, password: PASSWORD }),
        }),
        ["auth", "login"],
        { now: later(-200) },
      );
      return (await response.json()).data.sessionToken as string;
    };
    rina = await login("rina@nostro.test");
    andi = await login("andi@nostro.test");
    budi = await login("budi@nostro.test");
    dewi = await login("dewi@nostro.test");
    data(await call("POST", "shifts", { body: { id: randomUUID(), openingCash: 0 }, now: later(-180) }));
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("lists only managers of this store with the permission and a PIN", async () => {
    const { approvers } = data(await call("GET", "approvers?action=void"));
    expect(approvers.map((a: { membershipId: string }) => a.membershipId)).toEqual([member.budi]);
    expect(JSON.stringify(approvers)).not.toContain("pin_hash");
  });

  it("lets a cashier take off an item the kitchen never got, with no PIN", async () => {
    const order = await newOrder(false);
    const voided = data(await call("POST", `orders/${order.id}/void`, { body: { itemIds: [order.items[1]], reason: "Salah input" } }));
    expect(voided.order.subtotal).toBe(30_000);
    expect(voided.order.items.find((i: { id: string }) => i.id === order.items[1]).voided).toBe(true);
    const cancelled = data(await call("POST", `orders/${order.id}/cancel`, { body: { reason: "Tamu batal" } }));
    expect(cancelled.status).toBe("cancelled");
    // An unpaid cancel keeps the totals it had and owes nothing (review of #312).
    expect(cancelled).toMatchObject({ subtotal: 30_000, grandTotal: voided.order.grandTotal, outstanding: 0 });
    expect(await db.selectFrom("manager_approvals").select("id").execute()).toEqual([]);
  });

  it("asks for a manager once the kitchen has the item, and counts a wrong PIN even though it is refused", async () => {
    const order = await newOrder(true);
    const refused = await call("POST", `orders/${order.id}/void`, { body: { itemIds: [order.items[0]], reason: "Tamu batal", wasted: false } });
    expect(refused.status).toBe(403);
    expect(refused.body.error?.details).toMatchObject({ reason: "approval_required", permission: "order.void" });

    const wrong = await approve({ action: "void", orderId: order.id, itemIds: [order.items[0]], pin: "975318" });
    expect(wrong.status).toBe(403);
    expect(wrong.body.error).toMatchObject({ details: { reason: "wrong_pin", left: 4 } });
    expect(wrong.body.error?.message).toContain("Sisa 4");
    expect(await attempts()).toEqual([{ outcome: "wrong_pin", manager_id: member.budi, requested_by: member.rina }]);
    expect((await db.selectFrom("memberships").select("pin_failed_count").where("id", "=", member.budi).executeTakeFirstOrThrow()).pin_failed_count).toBe(1);
  });

  describe("the correction window without a PIN (#301)", () => {
    // Orders are placed at NOON; the window is the first 2 minutes after it.
    const at = (seconds: number) => new Date(NOON.getTime() + seconds * 1000);
    const voidOne = (orderId: string, itemId: string, now: Date, approvalId?: string) =>
      call("POST", `orders/${orderId}/void`, { body: { itemIds: [itemId], reason: "Salah input", ...(approvalId ? { approvalId } : {}) }, now });
    const events = (orderId: string) =>
      db.selectFrom("order_item_voids").select(["approval_id", "after_kitchen", "voided_by"]).where("order_id", "=", orderId).orderBy("created_at").execute();

    it("takes an item off with no PIN up to 2 minutes after it was added, and records the void", async () => {
      const order = await newOrder(false);
      data(await voidOne(order.id, order.items[1], at(120)));
      expect(await events(order.id)).toEqual([{ approval_id: null, after_kitchen: false, voided_by: member.rina }]);
      expect(await db.selectFrom("manager_approvals").select("id").where("order_id", "=", order.id).execute()).toEqual([]);
    });

    it("asks for a manager after 2 minutes in a store without a kitchen printer, for a void and a cancel", async () => {
      const order = await newOrder(false);
      const refused = await voidOne(order.id, order.items[0], at(121));
      expect(refused.status).toBe(403);
      expect(refused.body.error?.details).toMatchObject({ reason: "approval_required", permission: "order.void" });
      const cancel = await call("POST", `orders/${order.id}/cancel`, { body: { reason: "Tamu batal" }, now: at(180) });
      // A cancel follows the item rule (#363): the permission that skips the PIN is `order.void`.
      expect(cancel.body.error?.details).toMatchObject({ reason: "approval_required", permission: "order.void" });
      expect(await events(order.id)).toEqual([]);

      // With the PIN it goes through, and the void names the approval.
      const approval = data(await approve({ action: "void", orderId: order.id, itemIds: [order.items[0]] }, at(150)));
      data(await voidOne(order.id, order.items[0], at(180), approval.approvalId));
      // Past the window the kitchen has it, whether or not a ticket printed.
      expect(await events(order.id)).toEqual([{ approval_id: approval.approvalId, after_kitchen: true, voided_by: member.rina }]);
      // A holder of `order.void` acts in their own name, as after a printed ticket.
      data(await call("POST", `orders/${order.id}/void`, { session: budi, body: { itemIds: [order.items[1]], reason: "Salah input" }, now: at(600) }));
    });

    it("measures the window on the server's clock, so an offline void dated before the order still needs a PIN (review of #305)", async () => {
      const offlineVoid = (orderId: string, itemId: string, serverNow: Date) =>
        call("POST", "sync/push", {
          now: serverNow,
          body: {
            commands: [{
              commandId: randomUUID(), type: "order.void_items", membershipId: member.rina,
              // A device clock set back: a minute before the order was placed.
              deviceCreatedAt: at(-60).toISOString(),
              payload: { orderId, itemIds: [itemId], reason: "Salah input" },
            }],
          },
        });
      const order = await newOrder(false);
      const late = data(await offlineVoid(order.id, order.items[0], at(300)));
      expect(late.results[0].status).toBe("rejected");
      expect(late.results[0].error.message).toBe(OFFLINE_APPROVAL_MESSAGE.void);
      expect(await events(order.id)).toEqual([]);
      // Synced inside the window by the server's clock, it is still a slip fixed without a PIN.
      const early = data(await offlineVoid(order.id, order.items[1], at(90)));
      expect(early.results[0].status).toBe("applied");
      expect(await events(order.id)).toEqual([{ approval_id: null, after_kitchen: false, voided_by: member.rina }]);
    });

    describe("on an order placed offline, the tablet's clock against itself (review 5564827832 of #305)", () => {
      // Each order is placed at real NOON on a tablet whose clock is off by `skew` seconds, so its
      // `placed_at` is tablet time; the server got it through sync at `syncedAt` (server time).
      const offlineOrder = async (skew: number, syncedAt: number) => {
        const order = await newOrder(false);
        await db
          .updateTable("orders")
          .set({ placed_at: at(skew), device_created_at: at(skew), synced_at: at(syncedAt) })
          .where("id", "=", order.id)
          .execute();
        return order;
      };
      /** A void the tablet made offline, stamped with its clock, reaching the server at `serverNow`. */
      const pushVoid = async (orderId: string, itemId: string, tabletTime: number, serverNow: number) =>
        data(
          await call("POST", "sync/push", {
            now: at(serverNow),
            body: {
              commands: [{
                commandId: randomUUID(), type: "order.void_items", membershipId: member.rina,
                deviceCreatedAt: at(tabletTime).toISOString(),
                payload: { orderId, itemIds: [itemId], reason: "Salah input" },
              }],
            },
          }),
        ).results[0];

      it("lets a slow tablet fix a slip 10 seconds after the order with no PIN", async () => {
        // 5 minutes slow: the order reads NOON-5:00, the void NOON-4:50, both sent in one sync at NOON+0:20.
        const order = await offlineOrder(-300, 20);
        const result = await pushVoid(order.id, order.items[1], -290, 20);
        expect(result.status).toBe("applied");
        expect(await events(order.id)).toEqual([{ approval_id: null, after_kitchen: false, voided_by: member.rina }]);
      });

      it("asks a fast tablet for a manager 10 real minutes after the order", async () => {
        // 9 minutes fast: the order reads NOON+9:00 and synced at once; the void reads NOON+9:20 but
        // reached the server at NOON+10:00. Measured from the tablet's order time it would look like 1 minute.
        const order = await offlineOrder(540, 0);
        const result = await pushVoid(order.id, order.items[1], 560, 600);
        expect(result.status).toBe("rejected");
        expect(result.error.message).toBe(OFFLINE_APPROVAL_MESSAGE.void);
        expect(await events(order.id)).toEqual([]);
        // The same tablet, both stamps in one sync 20 seconds apart: inside the window on its own clock.
        const fresh = await offlineOrder(540, 600);
        expect((await pushVoid(fresh.id, fresh.items[1], 560, 600)).status).toBe("applied");
        // A tablet clock set back between the order and the void does not reopen it.
        const back = await offlineOrder(540, 600);
        expect((await pushVoid(back.id, back.items[1], 500, 600)).status).toBe("rejected");
      });

      it("asks for a manager on a void made online once the offline order has synced", async () => {
        // The server cannot tell how long the order sat on the tablet before it synced.
        const order = await offlineOrder(0, 20);
        const refused = await voidOne(order.id, order.items[0], at(30));
        expect(refused.body.error?.details).toMatchObject({ reason: "approval_required", permission: "order.void" });
      });
    });

    describe("on a scheduled pre-order, held until its release (ADR-043, review 5565417893 of #305)", () => {
      // Placed at NOON for a pickup that evening: the kitchen gets it at NOON+11:00.
      const held = async (releasedAt?: number) => {
        const order = await newOrder(false);
        await db
          .updateTable("orders")
          .set({ scheduled_at: at(11.5 * 3600), kitchen_release_at: at(11 * 3600), kitchen_released_at: releasedAt === undefined ? null : at(releasedAt) })
          .where("id", "=", order.id)
          .execute();
        return order;
      };

      it("fixes a slip with no PIN 3 minutes and 10 hours after it was placed, before the release, online and offline", async () => {
        const order = await held();
        data(await voidOne(order.id, order.items[0], at(180)));
        data(await voidOne(order.id, order.items[1], at(10 * 3600)));
        expect(await events(order.id)).toEqual([
          { approval_id: null, after_kitchen: false, voided_by: member.rina },
          { approval_id: null, after_kitchen: false, voided_by: member.rina },
        ]);
        // Offline the same: no "Internet putus" refusal for food the kitchen does not have.
        const offline = await held();
        const pushed = data(
          await call("POST", "sync/push", {
            now: at(3 * 3600),
            body: {
              commands: [{
                commandId: randomUUID(), type: "order.void_items", membershipId: member.rina,
                deviceCreatedAt: at(3 * 3600 - 30).toISOString(),
                payload: { orderId: offline.id, itemIds: [offline.items[0]], reason: "Salah input" },
              }],
            },
          }),
        );
        expect(pushed.results[0].status).toBe("applied");
        expect(await events(offline.id)).toEqual([{ approval_id: null, after_kitchen: false, voided_by: member.rina }]);
      });

      it("keeps the window open past the planned release until the server releases the order (review 5565575954 of #305)", async () => {
        // The tick is late, or a pay-first order waits for its payment: 30 minutes past the release time, no ticket queued.
        const order = await held();
        data(await voidOne(order.id, order.items[0], at(11 * 3600 + 1800)));
        const pushed = data(
          await call("POST", "sync/push", {
            now: at(11 * 3600 + 1900),
            body: {
              commands: [{
                commandId: randomUUID(), type: "order.void_items", membershipId: member.rina,
                deviceCreatedAt: at(11 * 3600 + 1850).toISOString(),
                payload: { orderId: order.id, itemIds: [order.items[1]], reason: "Salah input" },
              }],
            },
          }),
        );
        expect(pushed.results[0].status).toBe("applied");
        expect(await events(order.id)).toEqual([
          { approval_id: null, after_kitchen: false, voided_by: member.rina },
          { approval_id: null, after_kitchen: false, voided_by: member.rina },
        ]);
      });

      it("runs the 2 minutes from the release, then asks for a manager", async () => {
        const order = await held(11 * 3600);
        data(await voidOne(order.id, order.items[0], at(11 * 3600 + 120)));
        const refused = await voidOne(order.id, order.items[1], at(11 * 3600 + 121));
        expect(refused.body.error?.details).toMatchObject({ reason: "approval_required", permission: "order.void" });
        expect(await events(order.id)).toEqual([{ approval_id: null, after_kitchen: false, voided_by: member.rina }]);
      });
    });

    it("asks for a manager inside the 2 minutes once the item or its order moved on from the queue", async () => {
      const item = await newOrder(false);
      await db.updateTable("order_items").set({ kitchen_status: "preparing" }).where("id", "=", item.items[0]).execute();
      expect((await voidOne(item.id, item.items[0], at(30))).body.error?.details).toMatchObject({ reason: "approval_required" });
      // The other item of the same order is still queued and inside the window.
      data(await voidOne(item.id, item.items[1], at(30)));

      const order = await newOrder(false);
      await db.updateTable("orders").set({ status: "ready" }).where("id", "=", order.id).execute();
      expect((await voidOne(order.id, order.items[1], at(30))).body.error?.details).toMatchObject({ reason: "approval_required" });
    });

    describe("a whole-order cancel follows the item rule (#363)", () => {
      const cancel = (orderId: string, now: Date, body: Record<string, unknown> = {}) =>
        call("POST", `orders/${orderId}/cancel`, { session: dewi, body: { reason: "Tamu batal", ...body }, now });

      it("refuses a starter Kasir's cancel past the window without a PIN, and takes it with a manager's PIN and a reason", async () => {
        const order = await newOrder(false);
        const refused = await cancel(order.id, at(121));
        expect(refused.status).toBe(403);
        expect(refused.body.error?.details).toMatchObject({ reason: "approval_required", permission: "order.void", action: "cancel" });
        expect(await events(order.id)).toEqual([]);

        // The reason is checked on the server too, PIN or not.
        expect((await cancel(order.id, at(130), { reason: "  " })).status).toBe(400);

        const approval = data(await call("POST", "approvals", { session: dewi, body: { managerId: member.budi, pin: BUDI_PIN, reason: "Tamu batal", action: "cancel", orderId: order.id }, now: at(125) }));
        const cancelled = data(await cancel(order.id, at(130), { approvalId: approval.approvalId }));
        expect(cancelled.status).toBe("cancelled");
        expect(cancelled.cancelReason).toBe("Tamu batal");
        expect(await events(order.id)).toEqual([
          { approval_id: approval.approvalId, after_kitchen: true, voided_by: member.dewi },
          { approval_id: approval.approvalId, after_kitchen: true, voided_by: member.dewi },
        ]);
      });

      it("lets a starter Kasir cancel with no PIN while no item is in the kitchen yet", async () => {
        const order = await newOrder(false);
        expect(data(await cancel(order.id, at(60))).status).toBe("cancelled");
        expect(await db.selectFrom("manager_approvals").select("id").where("order_id", "=", order.id).execute()).toEqual([]);
      });

      it("asks for the PIN on a cancel made online once an offline order has synced (#305)", async () => {
        const order = await newOrder(false);
        await db.updateTable("orders").set({ device_created_at: NOON, synced_at: at(20) }).where("id", "=", order.id).execute();
        expect((await cancel(order.id, at(30))).body.error?.details).toMatchObject({ reason: "approval_required", permission: "order.void" });
      });

      it("does not let a cashier with `order.cancel` and a PIN approve a cancel", async () => {
        await setOwnPin(db, { merchantId: MERCHANT, membershipId: member.dewi }, "193746", "193746");
        const { approvers } = data(await call("GET", "approvers?action=cancel"));
        expect(approvers.map((a: { membershipId: string }) => a.membershipId)).toEqual([member.budi]);
        const order = await newOrder(true);
        const tries = await call("POST", "approvals", { body: { managerId: member.dewi, pin: "193746", reason: "Tamu batal", action: "cancel", orderId: order.id } });
        expect(tries.status).toBe(403);
        await db.updateTable("memberships").set({ pin_hash: null, pin_set_at: null }).where("id", "=", member.dewi).execute();
      });

      describe("the window ends at the first of the ticket going out, the order moving on, or 2 minutes (#363)", () => {
        let printerId = "";
        beforeAll(async () => {
          printerId = randomUUID();
          await db.insertInto("printers").values({ id: printerId, store_id: STORE, name: "Dapur uji", role: "kitchen", driver: "escpos", connection: "lan", address: "192.168.1.90:9100" }).execute();
        });
        afterAll(async () => {
          await db.deleteFrom("print_jobs").where("printer_id", "=", printerId).execute();
          await db.deleteFrom("printers").where("id", "=", printerId).execute();
        });
        const queueTicket = async (orderId: string, now: Date, reprint = false) =>
          data(await call("POST", `orders/${orderId}/print-kitchen`, { session: dewi, body: reprint ? { reprint: true } : {}, now })).jobs as { id: string }[];
        const sentAt = async (orderId: string) =>
          (await db.selectFrom("order_items").select("kitchen_sent_at").where("order_id", "=", orderId).where("depth", "=", 0).execute()).map((r) => r.kitchen_sent_at?.getTime() ?? null);
        const refusedForPin = (reply: Reply) => expect(reply.body.error?.details).toMatchObject({ reason: "approval_required", permission: "order.void" });

        it("is still open once the ticket is only queued, before it prints", async () => {
          const order = await newOrder(false);
          const jobs = await queueTicket(order.id, at(5));
          expect(jobs).toHaveLength(1);
          expect(await sentAt(order.id)).toEqual([null, null]);
          const view = data(await call("GET", `orders/${order.id}`, { now: at(30) }));
          expect(view.items.map((i: { pinFree: unknown }) => i.pinFree)).toEqual([{ until: at(120).toISOString() }, { until: at(120).toISOString() }]);
          expect(data(await cancel(order.id, at(30))).status).toBe("cancelled");
        });

        it("asks no \"sudah dibuat?\" and records no waste while the ticket is only queued, and asks once it goes out (#420)", async () => {
          const order = await newOrder(false);
          const [job] = await queueTicket(order.id, at(5));
          const queued = data(await call("GET", `orders/${order.id}`, { now: at(10) }));
          expect(queued.items.map((i: { sentToKitchen: boolean }) => i.sentToKitchen)).toEqual([false, false]);
          // The cashier answers "made" anyway: the food the kitchen never got comes back, not as waste.
          data(await call("POST", `orders/${order.id}/void`, { body: { itemIds: [order.items[1]], reason: "Salah input", wasted: true }, now: at(20) }));
          const queuedVoid = await db.selectFrom("order_item_voids").select(["wasted", "answer_defaulted"]).where("order_id", "=", order.id).executeTakeFirstOrThrow();
          expect(queuedVoid).toEqual({ wasted: false, answer_defaulted: false });
          data(await call("POST", `print-jobs/${job.id}/claim`, { session: dewi, body: {}, now: at(30) }));
          const sent = data(await call("GET", `orders/${order.id}`, { now: at(40) }));
          expect(sent.items.find((i: { id: string }) => i.id === order.items[0]).sentToKitchen).toBe(true);
        });

        it("asks no \"sudah dibuat?\" on a cancel either while the ticket is only queued (#420 review)", async () => {
          const order = await newOrder(false);
          await queueTicket(order.id, at(5));
          // The cashier answers "made" for both, per line and for the order: nothing was made yet.
          const lines = order.items.map((itemId) => ({ itemId, wasted: true }));
          expect(data(await cancel(order.id, at(20), { wasted: true, lines })).status).toBe("cancelled");
          const voids = await db.selectFrom("order_item_voids").select(["wasted", "answer_defaulted"]).where("order_id", "=", order.id).execute();
          expect(voids).toEqual([
            { wasted: false, answer_defaulted: false },
            { wasted: false, answer_defaulted: false },
          ]);
        });

        it("takes a voided line off its queued kitchen ticket, and withdraws a ticket left with nothing (#420 review)", async () => {
          const order = await newOrder(false);
          const [job] = await queueTicket(order.id, at(5));
          const ticket = () =>
            db.selectFrom("print_jobs").select(["status", "order_item_ids", "document"]).where("id", "=", job.id).executeTakeFirstOrThrow();
          const voided = data(await voidOne(order.id, order.items[1], at(20)));
          // The kitchen never got the Es Teh, so it gets no void ticket for it either.
          expect(voided.printJobs).toEqual([]);
          const kept = await ticket();
          expect(kept).toMatchObject({ status: "queued", order_item_ids: [order.items[0]] });
          expect((kept.document as { items: { name: string }[] }).items.map((line) => line.name)).toEqual(["Nasi Goreng"]);

          expect(data(await cancel(order.id, at(30))).status).toBe("cancelled");
          expect(await ticket()).toMatchObject({ status: "cancelled", order_item_ids: [order.items[0]] });
        });

        it("lays a failed kitchen ticket out again too, since the spooler retries it on its own (review of #502)", async () => {
          const order = await newOrder(false);
          const [job] = await queueTicket(order.id, at(5));
          await db.updateTable("print_jobs").set({ status: "failed" }).where("id", "=", job.id).execute();
          data(await voidOne(order.id, order.items[1], at(20)));
          const kept = await db.selectFrom("print_jobs").select(["status", "order_item_ids"]).where("id", "=", job.id).executeTakeFirstOrThrow();
          expect(kept).toEqual({ status: "failed", order_item_ids: [order.items[0]] });
        });

        it("ends once a device takes the ticket to the printer, and stays ended when it prints", async () => {
          const order = await newOrder(false);
          const [job] = await queueTicket(order.id, at(5));
          const claim = data(await call("POST", `print-jobs/${job.id}/claim`, { session: dewi, body: {}, now: at(10) }));
          expect(claim.claimed).toBe(true);
          expect(await sentAt(order.id)).toEqual([at(10).getTime(), at(10).getTime()]);
          refusedForPin(await cancel(order.id, at(20)));
          data(await call("PATCH", `print-jobs/${job.id}`, { session: dewi, body: { attempt: claim.attempt, outcome: "printed" }, now: at(15) }));
          expect(await sentAt(order.id)).toEqual([at(10).getTime(), at(10).getTime()]);
          refusedForPin(await cancel(order.id, at(20)));
          const view = data(await call("GET", `orders/${order.id}`, { now: at(20) }));
          expect(view.items.map((i: { pinFree: unknown }) => i.pinFree)).toEqual([null, null]);
        });

        it("ends when a ticket queued before 0077 names no items and goes to the printer (review 5569461243 of #380)", async () => {
          const order = await newOrder(false);
          const [job] = await queueTicket(order.id, at(5));
          // As the previous app version queued it during a rolling deploy.
          await db.updateTable("print_jobs").set({ order_item_ids: null }).where("id", "=", job.id).execute();
          const claim = data(await call("POST", `print-jobs/${job.id}/claim`, { session: dewi, body: {}, now: at(10) }));
          expect(claim.claimed).toBe(true);
          expect(await sentAt(order.id)).toEqual([at(10).getTime(), at(10).getTime()]);
          refusedForPin(await cancel(order.id, at(20)));
        });

        it("treats a ticket whose item list is empty as one that names no items (Hermes on #427)", async () => {
          const order = await newOrder(false);
          const [job] = await queueTicket(order.id, at(5));
          // 0077's trigger matches nothing in an empty list, so only the legacy path can stamp these items.
          await db.updateTable("print_jobs").set({ order_item_ids: [] }).where("id", "=", job.id).execute();
          const claim = data(await call("POST", `print-jobs/${job.id}/claim`, { session: dewi, body: {}, now: at(10) }));
          expect(claim.claimed).toBe(true);
          expect(await sentAt(order.id)).toEqual([at(10).getTime(), at(10).getTime()]);
          refusedForPin(await cancel(order.id, at(20)));
        });

        it("stamps a legacy ticket's items when the device reports it printed, too", async () => {
          const order = await newOrder(false);
          const [job] = await queueTicket(order.id, at(5));
          await db.updateTable("print_jobs").set({ order_item_ids: null }).where("id", "=", job.id).execute();
          const claim = data(await call("POST", `print-jobs/${job.id}/claim`, { session: dewi, body: {}, now: at(10) }));
          // Unstamped again, as if the claim had come from the previous version.
          await db.updateTable("order_items").set({ kitchen_sent_at: null }).where("order_id", "=", order.id).execute();
          data(await call("PATCH", `print-jobs/${job.id}`, { session: dewi, body: { attempt: claim.attempt, outcome: "printed" }, now: at(15) }));
          expect(await sentAt(order.id)).toEqual([at(15).getTime(), at(15).getTime()]);
        });

        it("ends with a manual \"Cetak ulang dapur\" of items that never had a ticket (PM, #363)", async () => {
          const order = await newOrder(false);
          await queueTicket(order.id, at(10), true);
          const items = await db.selectFrom("order_items").select(["kitchen_printed_at", "kitchen_sent_at"]).where("order_id", "=", order.id).where("depth", "=", 0).execute();
          expect(items.every((row) => row.kitchen_printed_at?.getTime() === at(10).getTime() && row.kitchen_sent_at?.getTime() === at(10).getTime())).toBe(true);
          // Inside the 2 minutes, but the kitchen has it now.
          refusedForPin(await cancel(order.id, at(20)));
          // A second reprint keeps the first ticket's time.
          await queueTicket(order.id, at(40), true);
          expect(await sentAt(order.id)).toEqual([at(10).getTime(), at(10).getTime()]);
        });

        it("ends at 2 minutes with the ticket still queued", async () => {
          const order = await newOrder(false);
          await queueTicket(order.id, at(5));
          data(await voidOne(order.id, order.items[1], at(120)));
          refusedForPin(await cancel(order.id, at(121)));
        });

        it("ends when the item or the order moves on from the queue, inside the 2 minutes", async () => {
          const item = await newOrder(false);
          await db.updateTable("order_items").set({ kitchen_status: "preparing" }).where("id", "=", item.items[0]).execute();
          refusedForPin(await cancel(item.id, at(30)));
          const order = await newOrder(false);
          await db.updateTable("orders").set({ status: "preparing" }).where("id", "=", order.id).execute();
          refusedForPin(await cancel(order.id, at(30)));
        });
      });

      it("promises no PIN-free cancel on a paid order inside the window, where giving the money back needs a PIN (review 5569195150)", async () => {
        const order = await newOrder(false);
        const qris = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").executeTakeFirstOrThrow();
        await db
          .insertInto("payments")
          .values({ order_id: order.id, merchant_payment_method_id: qris.id, amount: 38_000, status: "paid", idempotency_key: `test:${randomUUID()}`, provider_ref: `SRV-${order.id.slice(0, 8)}`, paid_at: at(10), created_at: at(10) })
          .execute();
        const view = data(await call("GET", `orders/${order.id}`, { now: at(30) }));
        expect(view.keptTotal).toBeGreaterThan(0);
        expect(view.items.map((i: { pinFree: unknown }) => i.pinFree)).toEqual([null, null]);
        // And the server asks for that PIN, as the missing label says.
        expect((await cancel(order.id, at(30))).body.error?.details).toMatchObject({ reason: "approval_required" });
      });

      it("tells Counter until when each line can go without a PIN, from the server's clock", async () => {
        const order = await newOrder(false);
        const early = data(await call("GET", `orders/${order.id}`, { now: at(40) }));
        expect(new Date(early.serverNow).getTime()).toBe(at(40).getTime());
        expect(early.items.map((i: { pinFree: { until: string } | null }) => i.pinFree && new Date(i.pinFree.until).getTime())).toEqual([at(120).getTime(), at(120).getTime()]);
        const late = data(await call("GET", `orders/${order.id}`, { now: at(121) }));
        expect(late.items.map((i: { pinFree: unknown }) => i.pinFree)).toEqual([null, null]);
      });
    });
  });

  it("spends a right PIN's approval once, only on the change it was given for", async () => {
    const order = await newOrder(true);
    const approval = data(await approve({ action: "void", orderId: order.id, itemIds: [order.items[0]] }));
    expect(approval).toMatchObject({ approvedBy: { membershipId: member.budi } });
    // A right PIN resets the count of wrong ones.
    expect((await db.selectFrom("memberships").select("pin_failed_count").where("id", "=", member.budi).executeTakeFirstOrThrow()).pin_failed_count).toBe(0);

    const other = await call("POST", `orders/${order.id}/void`, { body: { itemIds: [order.items[1]], reason: "Tamu batal", wasted: false, approvalId: approval.approvalId } });
    expect(other.body.error?.details).toMatchObject({ reason: "approval_mismatch" });
    const asCancel = await call("POST", `orders/${order.id}/cancel`, { body: { reason: "Tamu batal", wasted: false, approvalId: approval.approvalId } });
    expect(asCancel.body.error).toMatchObject({ message: "Izin manajer ini untuk tindakan lain. Minta lagi.", details: { reason: "approval_invalid" } });
    const byAndi = await call("POST", `orders/${order.id}/void`, { session: andi, body: { itemIds: [order.items[0]], reason: "Tamu batal", wasted: false, approvalId: approval.approvalId } });
    expect(byAndi.body.error).toMatchObject({ message: "Izin manajer ini bukan untuk pesanan atau kasir ini.", details: { reason: "approval_invalid" } });

    const voided = data(await call("POST", `orders/${order.id}/void`, { body: { itemIds: [order.items[0]], reason: "Tamu batal", wasted: false, approvalId: approval.approvalId } }));
    expect(voided.order.items.find((i: { id: string }) => i.id === order.items[0]).voided).toBe(true);
    const row = await db.selectFrom("manager_approvals").selectAll().where("id", "=", approval.approvalId).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ action: "void", order_id: order.id, requested_by: member.rina, approved_by: member.budi, reason: "Tamu batal" });
    expect(row.used_at).not.toBeNull();

    // Used once: the same approval does not void the other item, even if asked for it.
    const again = await call("POST", `orders/${order.id}/void`, { body: { itemIds: [order.items[0], order.items[1]], reason: "Tamu batal", wasted: false, approvalId: approval.approvalId } });
    expect(again.status).toBe(403);
  });

  it("refuses a used or expired approval", async () => {
    const order = await newOrder(true);
    const first = data(await approve({ action: "cancel", orderId: order.id }));
    const late = await call("POST", `orders/${order.id}/cancel`, { body: { reason: "Tamu batal", wasted: false, approvalId: first.approvalId }, now: later(6) });
    expect(late.body.error?.details).toMatchObject({ reason: "approval_expired" });

    const second = data(await approve({ action: "cancel", orderId: order.id }, later(6)));
    expect(data(await call("POST", `orders/${order.id}/cancel`, { body: { reason: "Tamu batal", wasted: false, approvalId: second.approvalId }, now: later(7) })).status).toBe("cancelled");
    const other = await newOrder(true);
    const reused = await call("POST", `orders/${other.id}/cancel`, { body: { reason: "Tamu batal", wasted: false, approvalId: second.approvalId }, now: later(7) });
    expect(reused.body.error?.details).toMatchObject({ reason: "approval_invalid" });
  });

  it("binds a discount approval to the amount, records it on the discount, and logs rupiah and percent", async () => {
    const order = await newOrder(false);
    const asked = await call("POST", `orders/${order.id}/discounts`, { body: { id: randomUUID(), amount: 10_000, reason: "Pelanggan tetap" } });
    expect(asked.body.error?.details).toMatchObject({ reason: "approval_required" });
    const approval = data(await approve({ action: "discount", orderId: order.id, amount: 10_000, reason: "Pelanggan tetap" }));
    const mismatch = await call("POST", `orders/${order.id}/discounts`, { body: { id: randomUUID(), amount: 15_000, reason: "Pelanggan tetap", approvalId: approval.approvalId } });
    expect(mismatch.body.error?.details).toMatchObject({ reason: "approval_mismatch" });
    const discountId = randomUUID();
    data(await call("POST", `orders/${order.id}/discounts`, { body: { id: discountId, amount: 10_000, reason: "Pelanggan tetap", approvalId: approval.approvalId } }));
    // The order sheet offers "Hapus" on it: a discount typed in at the till (#413).
    expect(data(await call("GET", `orders/${order.id}`)).discounts).toEqual([expect.objectContaining({ id: discountId, manual: true })]);
    const stored = await db.selectFrom("order_discounts").select(["approval_id", "applied_by"]).where("id", "=", discountId).executeTakeFirstOrThrow();
    expect(stored).toEqual({ approval_id: approval.approvalId, applied_by: member.rina });
    const row = await db.selectFrom("manager_approvals").select("payload").where("id", "=", approval.approvalId).executeTakeFirstOrThrow();
    // 10.000 of a 38.000 subtotal.
    expect(row.payload).toMatchObject({ match: { amount: 10_000 }, amount: 10_000, percentOfSubtotal: 26.3, subtotal: 38_000 });

    // Another cashier cannot take Rina's approved discount off (review of #213).
    const byAndi = await call("DELETE", `orders/${order.id}/discounts/${discountId}`, { session: andi });
    expect(byAndi.status).toBe(403);
    // It says who can, not just "no" (review of #213).
    expect(byAndi.body.error).toMatchObject({
      message: "Diskon ini disetujui untuk kasir lain. Minta kasir itu atau manajer menghapusnya.",
      details: { reason: "manager_required" },
    });
    expect(await db.selectFrom("order_discounts").select("id").where("id", "=", discountId).executeTakeFirst()).toBeDefined();
    // Rina typed the wrong amount: she takes her approved discount off again without a PIN.
    expect((await call("DELETE", `orders/${order.id}/discounts/${discountId}`)).status).toBe(200);
    expect(await db.selectFrom("order_discounts").select("id").where("id", "=", discountId).executeTakeFirst()).toBeUndefined();
  });

  it("locks a PIN after five wrong tries for 15 minutes, and opens again after", async () => {
    const order = await newOrder(true);
    const body = { action: "cancel", orderId: order.id };
    for (let i = 0; i < 4; i++) expect((await approve({ ...body, pin: "975318" })).body.error?.details.reason).toBe("wrong_pin");
    const fifth = await approve({ ...body, pin: "975318" });
    expect(fifth.body.error?.details).toMatchObject({ reason: "locked" });
    expect(fifth.body.error?.message).toMatch(/terkunci sampai \d{2}[.:]\d{2}/);
    // Even the right PIN waits out the lock.
    expect((await approve(body, later(1))).body.error?.details.reason).toBe("locked");
    expect((await approve(body, new Date(NOON.getTime() + PIN_LOCK_MS + 60_000))).status).toBe(200);
  });

  it("refuses an approver without the permission, without the store, or without a PIN", async () => {
    const order = await newOrder(true);
    const andiTries = await approve({ action: "cancel", orderId: order.id, managerId: member.andi });
    expect(andiTries.body.error?.details).toMatchObject({ reason: "not_allowed" });
    const kemang = await approve({ action: "cancel", orderId: order.id, managerId: member.kemang, pin: "135792" });
    expect(kemang.body.error?.details).toMatchObject({ reason: "not_allowed" });
    const sari = await approve({ action: "cancel", orderId: order.id, managerId: member.sari });
    expect(sari.body.error?.details).toMatchObject({ reason: "no_pin" });
    const outcomes = (await attempts()).slice(-3).map((a) => a.outcome);
    expect(outcomes).toEqual(["not_allowed", "not_allowed", "no_pin"]);
  });

  it("keeps PIN attempts for 90 days per device, so requests that are never limited cannot grow the table", async () => {
    const order = await newOrder(true);
    // Any request prunes, even one that is never limited: asking a cashier to approve.
    expect((await approve({ action: "cancel", orderId: order.id, managerId: member.andi }, later(30))).status).toBe(403);
    const recent = await db.selectFrom("manager_pin_attempts").selectAll().orderBy("id", "desc").executeTakeFirstOrThrow();
    const row = { ...recent, id: undefined };
    const days = (n: number) => new Date(later(30).getTime() - n * 24 * 60 * 60 * 1000);
    const old = await db.insertInto("manager_pin_attempts").values({ ...row, created_at: days(91) }).returning("id").executeTakeFirstOrThrow();
    const kept = await db.insertInto("manager_pin_attempts").values({ ...row, created_at: days(89) }).returning("id").executeTakeFirstOrThrow();
    expect((await approve({ action: "cancel", orderId: order.id, managerId: member.andi }, later(31))).status).toBe(403);
    const ids = (await db.selectFrom("manager_pin_attempts").select("id").where("id", "in", [old.id, kept.id]).execute()).map((r) => r.id);
    expect(ids).toEqual([kept.id]);
  });

  it("offline, refuses with what the cashier can do; a manager signed in acts in their own name", async () => {
    const order = await newOrder(true);
    const pushed = data(
      await call("POST", "sync/push", {
        body: {
          commands: [{ commandId: randomUUID(), type: "order.cancel", membershipId: member.rina, deviceCreatedAt: later(-1).toISOString(), payload: { orderId: order.id, reason: "Tamu batal", wasted: false } }],
        },
      }),
    );
    expect(pushed.results[0].status).toBe("rejected");
    expect(pushed.results[0].error.message).toBe(OFFLINE_APPROVAL_MESSAGE.cancel);

    const own = data(
      await call("POST", "sync/push", {
        session: budi,
        body: {
          commands: [{ commandId: randomUUID(), type: "order.cancel", membershipId: member.budi, deviceCreatedAt: later(-1).toISOString(), payload: { orderId: order.id, reason: "Tamu batal", wasted: false } }],
        },
      }),
    );
    expect(own.results[0].status).toBe("applied");
    const history = await db.selectFrom("order_status_history").select(["to_status", "actor_id"]).where("order_id", "=", order.id).where("to_status", "=", "cancelled").executeTakeFirstOrThrow();
    expect(history.actor_id).toBe(member.budi);
  });

  it("does not count approvals that succeed towards the device's limit", async () => {
    // A lunch rush: 25 right PINs on one till inside 15 minutes, more than the limit of failed tries.
    const order = await newOrder(true);
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) statuses.push((await approve({ action: "cancel", orderId: order.id }, later(300 + i / 2))).status);
    expect(statuses).toEqual(Array(25).fill(200));
  });

  it("says no manager has a PIN when the owner has cleared the last one", async () => {
    await clearMemberPin(db, { merchantId: MERCHANT, membershipId: member.owner }, member.budi);
    expect((await db.selectFrom("memberships").select("pin_hash").where("id", "=", member.budi).executeTakeFirstOrThrow()).pin_hash).toBeNull();
    const order = await newOrder(true);
    const refused = await call("POST", `orders/${order.id}/cancel`, { body: { reason: "Tamu batal", wasted: false } });
    expect(refused.body.error).toMatchObject({ message: NO_MANAGER_PIN_MESSAGE, details: { reason: "no_manager_pin" } });
  });

  it("limits wrong PINs per device across managers, and only wrong PINs", async () => {
    await setOwnPin(db, { merchantId: MERCHANT, membershipId: member.budi }, BUDI_PIN, BUDI_PIN);
    const order = await newOrder(true);
    // Asking someone who cannot approve, or a manager with no PIN yet, types no PIN: never limited.
    for (let i = 0; i < 25; i++) {
      const managerId = i % 2 ? member.andi : member.sari;
      expect((await approve({ action: "cancel", orderId: order.id, managerId }, later(600))).status).toBe(403);
    }
    // Wrong PINs are: Budi's locks at five, and the tries against the lock count on until the device stops.
    let last: Reply | null = null;
    for (let i = 0; i < 25 && last?.status !== 429; i++) last = await approve({ action: "cancel", orderId: order.id, pin: "975318" }, later(600));
    expect(last?.status).toBe(429);
    expect(last?.body.error?.details).toMatchObject({ reason: "rate_limited" });
    expect((await attempts()).at(-1)?.outcome).toBe("rate_limited");
  });
});
