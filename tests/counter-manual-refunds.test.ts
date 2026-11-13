import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { hashPassword } from "@/server/auth/password";
import { handleCounterRequest } from "@/server/counter/http";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { registerCounterDevice } from "./counter-device";

/*
 * Refund manual at the till (PAY-09, R-PB9-04/05): the store's pending refunds, marked returned once,
 * only by a holder of payment.config, and only for this store. Needs TEST_DATABASE_URL.
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const NOON = new Date("2026-11-13T12:00:00+07:00");
const PASSWORD = "kasir-nostro-2026";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

describe.skipIf(!testDatabaseUrl)(
  "Refund manual at Counter against PostgreSQL",
  () => {
    let db: Kysely<DB>;
    let deviceToken = "";
    const session: Record<string, string> = {};
    let methodId = "";

    const call = async (
      method: string,
      route: string,
      who: string,
      now = NOON,
    ) => {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "x-device-token": deviceToken,
        authorization: `Bearer ${session[who]}`,
      };
      if (method !== "GET") headers["idempotency-key"] = randomUUID();
      const response = await handleCounterRequest(
        db,
        new Request(`http://counter.test/api/counter/v1/${route}`, {
          method,
          headers,
          body: method === "GET" ? undefined : "{}",
        }),
        route.split("/"),
        { now },
      );
      return {
        status: response.status,
        body: (await response.json()) as Loose,
      };
    };

    /** A paid order of the store with a QRIS payment and a pending refund on it, as a late payment leaves it. */
    async function pendingRefund(
      storeId: string,
      amount: number,
      reason: string,
    ) {
      const order = await db
        .insertInto("orders")
        .values({
          merchant_id: MERCHANT,
          store_id: storeId,
          order_no: `Z${randomUUID().slice(0, 3).toUpperCase()}`,
          channel: "takeaway",
          business_date: "2026-11-13",
          rounding_mode: "none",
          status: "cancelled",
          payment_status: "paid",
          subtotal: amount,
          grand_total: amount,
        })
        .returning(["id", "order_no"])
        .executeTakeFirstOrThrow();
      const payment = await db
        .insertInto("payments")
        .values({
          order_id: order.id,
          merchant_payment_method_id: methodId,
          amount,
          status: "paid",
          idempotency_key: `test:${randomUUID()}`,
          paid_at: NOON,
          created_at: NOON,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const refund = await db
        .insertInto("refunds")
        .values({
          order_id: order.id,
          payment_id: payment.id,
          amount,
          reason,
          status: "pending",
          created_at: NOON,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return { refundId: refund.id, orderNo: order.order_no as string };
    }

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
          pool: new Pool({ connectionString: testDatabaseUrl }),
        }),
      });

      methodId = (
        await db
          .selectFrom("merchant_payment_methods")
          .select("id")
          .where("merchant_id", "=", MERCHANT)
          .where("payment_method_code", "=", "qris")
          .executeTakeFirstOrThrow()
      ).id;
      const role = async (name: string, codes: string[]) => {
        const id = (
          await db
            .insertInto("roles")
            .values({ merchant_id: MERCHANT, name })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
        await db
          .insertInto("role_permissions")
          .values(codes.map((code) => ({ role_id: id, permission_code: code })))
          .execute();
        return id;
      };
      const kasir = await role("Kasir", [
        "counter.access",
        "order.create",
        "payment.take",
      ]);
      const manajer = await role("Manajer", [
        "counter.access",
        "order.create",
        "payment.take",
        "payment.config",
      ]);
      const hash = await hashPassword(PASSWORD);
      for (const [key, roleId] of [
        ["rina", kasir],
        ["budi", manajer],
      ] as const) {
        const user = await db
          .insertInto("users")
          .values({
            email: `${key}@nostro.test`,
            full_name: key,
            password_hash: hash,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        await db
          .insertInto("memberships")
          .values({
            user_id: user.id,
            merchant_id: MERCHANT,
            role_id: roleId,
            status: "active",
          })
          .execute();
      }
      deviceToken = (
        await registerCounterDevice(
          db,
          {
            merchantId: MERCHANT,
            storeId: STORE,
            code: "POS-01",
            name: "Kasir depan",
          },
          new Date(NOON.getTime() - 300 * 60_000),
        )
      ).deviceToken;
      for (const key of ["rina", "budi"]) {
        const response = await handleCounterRequest(
          db,
          new Request("http://counter.test/api/counter/v1/auth/login", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-device-token": deviceToken,
            },
            body: JSON.stringify({
              email: `${key}@nostro.test`,
              password: PASSWORD,
            }),
          }),
          ["auth", "login"],
          { now: new Date(NOON.getTime() - 200 * 60_000) },
        );
        session[key] = (await response.json()).data.sessionToken;
      }
    });

    afterAll(async () => {
      await db?.destroy();
    });

    it("lists the store's pending refunds oldest first, for payment.config only", async () => {
      const first = await pendingRefund(
        STORE,
        83_000,
        "Pembayaran online masuk setelah pesanan ini berakhir.",
      );
      const list = await call("GET", "refunds/pending", "budi");
      expect(list.status).toBe(200);
      expect(list.body.data).toEqual([
        expect.objectContaining({
          id: first.refundId,
          orderNo: first.orderNo,
          amount: 83_000,
        }),
      ]);
      const refused = await call("GET", "refunds/pending", "rina");
      expect(refused.status).toBe(403);
      expect(refused.body.error.details).toMatchObject({
        permission: "payment.config",
      });
    });

    it("marks a refund returned once, audited, and a second mark changes nothing", async () => {
      const r = await pendingRefund(
        STORE,
        45_000,
        "Pesanan sudah dibayar dengan cara lain.",
      );
      expect(
        (await call("POST", `refunds/${r.refundId}/done`, "rina")).status,
      ).toBe(403);
      expect(
        (
          await db
            .selectFrom("refunds")
            .select("status")
            .where("id", "=", r.refundId)
            .executeTakeFirstOrThrow()
        ).status,
      ).toBe("pending");

      const done = await call("POST", `refunds/${r.refundId}/done`, "budi");
      expect(done.status).toBe(200);
      expect(done.body.data).toMatchObject({
        id: r.refundId,
        status: "succeeded",
        amount: 45_000,
      });
      const again = await call("POST", `refunds/${r.refundId}/done`, "budi");
      expect(again.status).toBe(200);
      const row = await db
        .selectFrom("refunds")
        .select(["status", "completed_at"])
        .where("id", "=", r.refundId)
        .executeTakeFirstOrThrow();
      expect(row.status).toBe("succeeded");
      expect(row.completed_at).not.toBeNull();
      const audit = await db
        .selectFrom("settings_audit_log")
        .select(["changed_via", "device_id"])
        .where("table_name", "=", "refunds")
        .where("record_id", "=", r.refundId)
        .execute();
      expect(audit).toHaveLength(1);
      expect(audit[0].changed_via).toBe("counter");
      expect(
        (await call("GET", "refunds/pending", "budi")).body.data.map(
          (x: { id: string }) => x.id,
        ),
      ).not.toContain(r.refundId);
    });

    it("refuses a refund that failed: it is not waiting to be handed back", async () => {
      const r = await pendingRefund(STORE, 9_000, "Gagal");
      await db
        .updateTable("refunds")
        .set({ status: "failed" })
        .where("id", "=", r.refundId)
        .execute();
      const refused = await call("POST", `refunds/${r.refundId}/done`, "budi");
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe("invalid_state");
    });

    it("does not show or mark a refund of another store, nor an unknown one", async () => {
      const other = await db
        .selectFrom("stores")
        .select("id")
        .where("merchant_id", "=", MERCHANT)
        .where("id", "<>", STORE)
        .executeTakeFirst();
      if (other) {
        const r = await pendingRefund(other.id, 12_000, "Telat");
        expect(
          (await call("GET", "refunds/pending", "budi")).body.data.map(
            (x: { id: string }) => x.id,
          ),
        ).not.toContain(r.refundId);
        expect(
          (await call("POST", `refunds/${r.refundId}/done`, "budi")).status,
        ).toBe(404);
      }
      expect(
        (await call("POST", `refunds/${randomUUID()}/done`, "budi")).status,
      ).toBe(404);
    });
  },
);
