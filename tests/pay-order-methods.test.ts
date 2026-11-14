import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/server/payments/providers", () => ({ isGatewayOn: async () => ({ integrationId: "int-1", providerCode: "servana_pay", name: "Servana Pay" }) }));
const { ensureOrderMethod } = await import("@/server/payments/pay/order-methods");

/** A Kysely stand-in that records the row an insert would write. */
function recorder() {
  const rows: unknown[] = [];
  const updates: unknown[] = [];
  const oc = { columns: () => ({ doUpdateSet: (set: unknown) => (updates.push(set), {}) }) };
  const db = { insertInto: () => ({ values: (row: unknown) => ({ onConflict: (build: (oc: unknown) => unknown) => (build(oc), { execute: async () => void rows.push(row) }) }) }) };
  return { db: db as never, rows, updates };
}

describe("Studio Pay switch gives Order the method", () => {
  it("writes Order's code for a wallet and a bank, linked to the gateway", async () => {
    const { db, rows } = recorder();
    await ensureOrderMethod(db, "m", "ewallet_ovo");
    await ensureOrderMethod(db, "m", "va_bca");
    expect(rows).toEqual([
      { merchant_id: "m", payment_method_code: "ovo", integration_id: "int-1", is_enabled: true },
      { merchant_id: "m", payment_method_code: "va_bca", integration_id: "int-1", is_enabled: true },
    ]);
  });
  it("moves an existing row to the current gateway too", async () => {
    const { db, updates } = recorder();
    await ensureOrderMethod(db, "m", "qris");
    expect(updates).toEqual([{ is_enabled: true, integration_id: "int-1" }]);
  });
  it("ignores a method Order does not know", async () => {
    const { db, rows } = recorder();
    await ensureOrderMethod(db, "m", "gopay");
    expect(rows).toEqual([]);
  });
});
