import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

const { GET } = await import("@/app/order/[tenantSlug]/route");

// The server behind Coolify's proxy sees its own address, not the one the guest scanned.
const scan = (query: string) =>
  GET(new NextRequest(`http://localhost:3000/order/nostro-cafe${query}`, { headers: { host: "order.nostro.id" } }), {
    params: Promise.resolve({ tenantSlug: "nostro-cafe" }),
  });

describe("guest entry link", () => {
  it("sends a table QR scan to the menu on the same host and remembers the table", async () => {
    const response = await scan("?t=dev-table-1&utm_source=qr");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/order/nostro-cafe/menu?utm_source=qr");
    expect(response.headers.get("set-cookie")).toMatch(/^servana_entry=t%3Adev-table-1; Path=\/order\/nostro-cafe;.*HttpOnly/);
  });

  it("keeps the picker's marker out of the menu address and the cookie", async () => {
    const response = await scan("?store=TBT&via=picker");
    expect(response.headers.get("location")).toBe("/order/nostro-cafe/menu");
    expect(response.headers.get("set-cookie")).toMatch(/^servana_entry=c%3ATBT;/);
  });

  it("forgets an earlier scan on the plain link", async () => {
    const response = await scan("");
    expect(response.headers.get("location")).toBe("/order/nostro-cafe/menu");
    expect(response.headers.get("set-cookie")).toMatch(/^servana_entry=; Path=\/order\/nostro-cafe;.*Expires=Thu, 01 Jan 1970/);
  });
});
