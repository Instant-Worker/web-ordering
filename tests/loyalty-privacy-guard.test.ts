import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * A guest's points, tier, vouchers and rewards reach Servana Order only through `loyaltyView`
 * (src/server/order/loyalty.ts), which answers them only to a number verified by WhatsApp code (#365).
 * A new route or server action that called CRM's `guestLoyalty` itself would skip that gate, so no file
 * outside CRM and that module may use it. The database suite (tests/guest-loyalty.test.ts) checks the gate.
 */

async function sources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sources(full);
      return Promise.resolve(/\.(ts|tsx)$/.test(entry.name) ? [full] : []);
    }),
  );
  return nested.flat();
}

describe("the account of a guest number has one gate (#365)", () => {
  it("uses CRM's guestLoyalty only in CRM and in the gate itself", async () => {
    const root = path.join(process.cwd(), "src");
    const allowed = new Set([path.join(root, "server/crm/guest.ts"), path.join(root, "server/order/loyalty.ts")]);
    const offenders: string[] = [];
    for (const file of await sources(root)) {
      if (allowed.has(file)) continue;
      if (/\bguestLoyalty\b/.test(await readFile(file, "utf8"))) offenders.push(path.relative(process.cwd(), file));
    }
    expect(offenders).toEqual([]);
  });
});
