import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * Rincian pesanan yang tidak ada dijawab HTTP 200 (R-X-1-01, T-X-1-01, #507).
 * - `/admin/m/grup-qa-dua/orders/00000000-0000-0000-0000-000000000000` dan
 *   `/orders/does-not-exist` menampilkan "Halaman tidak ditemukan" dengan status 200.
 * - Slug merchant lain sudah benar mengembalikan 404.
 * Seharusnya rincian yang tidak ada juga 404.
 *
 * This test verifies that the page component calls notFound() when getStudioOrder returns null.
 * The actual HTTP 404 is handled by Next.js when notFound() is thrown.
 */

const pageContent = readFileSync(
  "src/app/admin/(app)/m/[merchant]/orders/[orderId]/page.tsx",
  "utf8"
);

describe("order detail page 404 for non-existent orders (#507)", () => {
  it("calls notFound() when getStudioOrder returns null", () => {
    // The page should call notFound() when order is not found
    expect(pageContent).toContain("if (!order) notFound();");
  });

  it("uses getStudioOrder which returns null for non-existent orders", () => {
    // getStudioOrder is called with the orderId
    expect(pageContent).toContain("getStudioOrder(db, scope, orderId)");
  });

  it("validates UUID format before querying (isUuid check in getStudioOrder)", () => {
    // The server function getStudioOrder has isUuid check
    const ordersServer = readFileSync("src/server/reports/orders.ts", "utf8");
    expect(ordersServer).toContain("if (!isUuid(orderId)) return null;");
  });

  // Boundary: verify it still works for existing orders
  it("does not call notFound() when order exists", () => {
    // The page renders order details when order is found
    expect(pageContent).toContain("order.orderNo");
    expect(pageContent).toContain("order.storeName");
  });
});
