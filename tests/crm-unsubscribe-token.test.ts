import { describe, expect, it } from "vitest";
import { readUnsubscribeToken, signUnsubscribeToken, unsubscribeSecret } from "@/server/crm/unsubscribe-token";

/*
 * The signed link in a promo email's List-Unsubscribe header and footer (#535): no login, so the
 * signature is the only thing between a stranger and someone else's consent.
 */

const SECRET = "s".repeat(40);
const env = { CRM_UNSUBSCRIBE_SECRET: SECRET };
const scope = { merchantId: "4e0d0000-0000-4000-8000-000000000001", customerId: "7a1c0000-0000-4000-8000-0000000000aa", channel: "email" as const };

describe("unsubscribe token", () => {
  it("reads back the merchant, customer and channel it was signed for", () => {
    const token = signUnsubscribeToken(scope, env)!;
    expect(token).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(readUnsubscribeToken(token, env)).toEqual(scope);
  });

  it("is the same for the same scope, so every email to one customer carries one link", () => {
    expect(signUnsubscribeToken(scope, env)).toBe(signUnsubscribeToken(scope, env));
  });

  it("refuses a token whose merchant, customer or channel was changed", () => {
    const token = signUnsubscribeToken(scope, env)!;
    const [version, , mac] = token.split(".");
    for (const changed of [
      { ...scope, merchantId: "4e0d0000-0000-4000-8000-000000000002" },
      { ...scope, customerId: "7a1c0000-0000-4000-8000-0000000000ab" },
      { ...scope, channel: "whatsapp" },
    ]) {
      const forged = `${version}.${Buffer.from(JSON.stringify({ m: changed.merchantId, c: changed.customerId, ch: changed.channel })).toString("base64url")}.${mac}`;
      expect(readUnsubscribeToken(forged, env)).toBeNull();
    }
  });

  it("refuses a token signed with another secret, another version, or a cut signature", () => {
    const token = signUnsubscribeToken(scope, env)!;
    expect(readUnsubscribeToken(token, { CRM_UNSUBSCRIBE_SECRET: "t".repeat(40) })).toBeNull();
    expect(readUnsubscribeToken(token.replace(/^v1\./, "v2."), env)).toBeNull();
    expect(readUnsubscribeToken(token.slice(0, -4), env)).toBeNull();
  });

  it("refuses malformed input without throwing", () => {
    for (const bad of ["", "v1", "v1..", "v1.e30.", "v1.!!!.abc", "a.b.c.d", `v1.${Buffer.from("not json").toString("base64url")}.abc`, "x".repeat(5000)]) {
      expect(readUnsubscribeToken(bad, env)).toBeNull();
    }
    // A well-signed payload with the wrong shape is refused too.
    const odd = Buffer.from(JSON.stringify({ m: 1, c: [], ch: "sms" })).toString("base64url");
    expect(readUnsubscribeToken(`v1.${odd}.abc`, env)).toBeNull();
  });

  it("treats a missing or short secret as unset: nothing is signed and nothing verifies", () => {
    expect(unsubscribeSecret({})).toBeNull();
    expect(unsubscribeSecret({ CRM_UNSUBSCRIBE_SECRET: "short" })).toBeNull();
    expect(unsubscribeSecret({ CRM_UNSUBSCRIBE_SECRET: `  ${SECRET}  ` })).toBe(SECRET);
    expect(signUnsubscribeToken(scope, {})).toBeNull();
    const token = signUnsubscribeToken(scope, env)!;
    expect(readUnsubscribeToken(token, {})).toBeNull();
    expect(readUnsubscribeToken(token, { CRM_UNSUBSCRIBE_SECRET: "short" })).toBeNull();
  });
});
