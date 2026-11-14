import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from "kysely";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
const { buildOpsOrdersTable } = await import("@/server/agent/tools/ops-orders");
const { factsFromTable, narration } = await import("@/server/agent/slots");

/* The Operasional table (AGT-00): order counts per status, with figures reachable only through slots. */
const dbWith = (rows: { status: string; orders: string }[]) =>
  new Kysely({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => ({
        init: async () => undefined,
        acquireConnection: async () => ({ executeQuery: async () => ({ rows }) as never, streamQuery: async function* () {} }),
        beginTransaction: async () => undefined,
        commitTransaction: async () => undefined,
        rollbackTransaction: async () => undefined,
        releaseConnection: async () => undefined,
        destroy: async () => undefined,
      }),
      createIntrospector: (d: Kysely<unknown>) => new PostgresIntrospector(d),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  }) as never;

describe("the orders-by-status table", () => {
  const filter = { storeId: null, from: "2026-11-14", to: "2026-11-14", channel: null } as never;
  const scope = { merchantId: "m", storeIds: null };
  const rows = [
    { status: "completed", orders: "30" },
    { status: "cancelled", orders: "2" },
    { status: "placed", orders: "4" },
  ];

  it("orders statuses as the order list does, labels them, and totals them", async () => {
    const table = await buildOpsOrdersTable(dbWith(rows), scope, "kedai", filter, new Date("2026-11-14T00:00:00Z"));
    expect(table.id).toBe("ops-orders:2026-11-14:2026-11-14");
    // Every status is a row, so "0 waiting" can be read from the table.
    expect(table.rows).toHaveLength(10);
    expect(table.rows.filter((r) => r.orders).map((r) => r.orders)).toEqual([4, 30, 2]);
    expect(table.rows[0]).toMatchObject({ status: "Menunggu bayar", orders: 0 });
    expect(table.totals).toMatchObject({ orders: 36 });
    expect(table.sourceHref).toBe("/admin/m/kedai/orders?from=2026-11-14&to=2026-11-14");
  });

  it("fills slots from the table and refuses a typed figure", async () => {
    const table = { ...(await buildOpsOrdersTable(dbWith(rows), scope, "kedai", filter)), ref: "t1" };
    const facts = factsFromTable(table, "t1");
    expect(narration("Ada {{fact:t1.totals.orders}} pesanan.", facts)).toBe("Ada 36 pesanan.");
    expect(() => narration("Ada 36 pesanan.", facts)).toThrow();
  });

  it("is empty, not invented, when there are no orders", async () => {
    const table = await buildOpsOrdersTable(dbWith([]), scope, "kedai", filter);
    expect(table.rows).toEqual([]);
    expect(table.totals).toMatchObject({ orders: 0 });
  });
});
