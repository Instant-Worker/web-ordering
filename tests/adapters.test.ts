import { describe, expect, it } from "vitest";
import { FixturePosAdapter } from "@/lib/integrations/pos-adapter";

describe("fixture POS adapter", () => {
  it("returns a tenant-scoped menu snapshot", async () => {
    const adapter = new FixturePosAdapter();
    const snapshot = await adapter.getMenuSnapshot("tenant_nostro_cafe");

    expect(snapshot.tenantId).toBe("tenant_nostro_cafe");
    expect(snapshot.source).toBe("FIXTURE");
  });

  it("rejects cross-tenant reads", async () => {
    const adapter = new FixturePosAdapter();

    await expect(adapter.getMenuSnapshot("tenant_other")).rejects.toThrow(
      "does not belong to the requested tenant",
    );
  });
});
