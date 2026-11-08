import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * A guest's points, tier, vouchers and rewards reach Servana Order only through `loyaltyView`
 * (src/server/order/loyalty.ts), which answers them only to a number verified by WhatsApp code (#365),
 * and reach the cashier only behind Counter's proof for the order (src/server/counter/member.ts, #403).
 * A new route or server action that read the account itself (CRM's `guestLoyalty`, or the member behind
 * a phone through `getCustomer` or `memberIdForPhone`) would skip that gate. Outside CRM and Studio's
 * signed-in pages (`src/app/admin/(app)`; the reset and invite pages next to it open without a session,
 * so they are not allowed), only the modules listed below may use them, each for the reason given there.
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
    const inside = [path.join(root, "server/crm") + path.sep, path.join(root, "app/admin/(app)") + path.sep];
    const allowed = new Map([
      // The gate: no account for an unverified session, and rewards only for a verified one.
      [path.join(root, "server/order/loyalty.ts"), "loyaltyView and redeemGuestReward check the session first"],
      // Vouchers at checkout: voucherContext refuses an unverified session before memberIdForPhone.
      [path.join(root, "server/order/place.ts"), "voucherContext checks the session first"],
      // Kak Servi favourites and new dishes (ROB-05f, ADR-107): the member is looked up only behind a verified guest session, and only the dish
      // ids of their counted orders leave the module (no account, points, vouchers or number). tests/robot-favourite-newdish.test.ts checks the gate.
      [path.join(root, "server/robot/guest-history.ts"), "verifiedCustomerOfSession reads the member only for a verified session; only dish ids leave"],
      // Counter (#403, ADR-077): the masked lookup reads no account; memberView and the vouchers need a
      // live proof (WhatsApp code or member QR) for the order, and tests/counter-member.test.ts guards
      // the answers (no full number, no history, no ledger).
      [path.join(root, "server/counter/member.ts"), "memberView and the redeem commands check the order's proof first"],
      // WhatsApp keywords (ADR-091, #745): a message proves no number (D1), so the answer goes only to the
      // number that wrote, and only as a first name, points and vouchers without a code, no full number or
      // email. tests/wa-keyword-guest.test.ts checks the shape of every answer.
      [path.join(root, "server/whatsapp/inbound/handlers/redeem.ts"), "lists the rewards of the number that wrote and makes a redeem code for it; takes no points"],
      [path.join(root, "server/whatsapp/inbound/handlers/guest.ts"), "answers only to the number that wrote, in the small form, with the merchant's switch on"],
    ]);
    const offenders: string[] = [];
    const users: string[] = [];
    for (const file of await sources(root)) {
      if (inside.some((dir) => file.startsWith(dir))) continue;
      if (!/\b(guestLoyalty|getCustomer|memberIdForPhone)\b/.test(await readFile(file, "utf8"))) continue;
      users.push(file);
      if (!allowed.has(file)) offenders.push(`${path.relative(process.cwd(), file)}: not allowed; read the account through loyaltyView`);
    }
    expect(offenders).toEqual([]);
    // Every exemption is still in use, with its reason in the failure when one is not.
    const unused = [...allowed].filter(([file]) => !users.includes(file)).map(([file, reason]) => `${path.relative(process.cwd(), file)} (${reason}) no longer reads the account; drop its exemption`);
    expect(unused).toEqual([]);
  });
});
