import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * A guest's points, tier, vouchers and rewards reach Servana Order only through `loyaltyView`
 * (src/server/order/loyalty.ts), which answers them only to a number verified by WhatsApp code (#365).
 * A new route or server action that read the account itself (CRM's `guestLoyalty`, or the member behind
 * a phone through `getCustomer` or `memberIdForPhone`) would skip that gate. Outside CRM and Studio
 * (which staff sign in to), only the modules listed below may use them, each for a reason given there.
 * The database suite (tests/guest-loyalty.test.ts) checks the gate itself.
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
  it("reads a member's account only in CRM, Studio and the modules that check the session first", async () => {
    const root = path.join(process.cwd(), "src");
    const inside = [path.join(root, "server/crm") + path.sep, path.join(root, "app/admin") + path.sep];
    const allowed = new Map([
      // The gate: no account for an unverified session, and rewards only for a verified one.
      [path.join(root, "server/order/loyalty.ts"), "loyaltyView and redeemGuestReward check the session first"],
      // Vouchers at checkout: voucherContext refuses an unverified session before memberIdForPhone.
      [path.join(root, "server/order/place.ts"), "voucherContext checks the session first"],
    ]);
    const offenders: string[] = [];
    for (const file of await sources(root)) {
      if (allowed.has(file) || inside.some((dir) => file.startsWith(dir))) continue;
      if (/\b(guestLoyalty|getCustomer|memberIdForPhone)\b/.test(await readFile(file, "utf8"))) offenders.push(path.relative(process.cwd(), file));
    }
    expect(offenders).toEqual([]);
  });
});
