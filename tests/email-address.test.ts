import { describe, expect, it } from "vitest";
import { isEmailAddress } from "@/lib/contact";
import { normalizeEmail } from "@/server/crm/contact";

/*
 * The shared check for an address that is mailed (QA of #649): the Poin saya form and the server's opt-in
 * request refuse the same addresses. QA found `x@y..id` and `<b>x</b>@b.id` accepted and mailed.
 * CRM's normalizeEmail is how a customer is matched, so it keeps its older rule: an address stored
 * before the strict check must still find its customer (Hermes on #649, ADR-080).
 */

const REFUSED = [
  "x@y..id",
  "<b>x</b>@b.id",
  "a@b",
  "a@b.i",
  "a@b.123",
  ".a@b.id",
  "a.@b.id",
  "a..b@b.id",
  "a@-b.id",
  "a@b-.id",
  "a@.b.id",
  "a@b.id.",
  "a b@c.id",
  "a@b@c.id",
  '"x"@b.id',
  "x@b.id<script>",
  "x@b_c.id",
  "@b.id",
  "x@",
  `${"a".repeat(65)}@b.id`,
  `a@${"b".repeat(250)}.id`,
  "",
];

const ACCEPTED: [string, string][] = [
  ["rani.putri@contoh.id", "rani.putri@contoh.id"],
  ["  Owner@Nostro.TEST ", "owner@nostro.test"],
  ["a+promo@sub.domain.co.id", "a+promo@sub.domain.co.id"],
  ["o'brien@mail-server.com", "o'brien@mail-server.com"],
  ["user_1%x@b2b.id", "user_1%x@b2b.id"],
  ["a@xn--80ak6aa92e.xn--p1ai", "a@xn--80ak6aa92e.xn--p1ai"],
];

describe("isEmailAddress", () => {
  it.each(REFUSED)("refuses %j", (raw) => {
    expect(isEmailAddress(raw)).toBe(false);
    expect(isEmailAddress(normalizeEmail(raw) ?? "")).toBe(false);
  });

  it.each(ACCEPTED)("accepts %j", (raw, stored) => {
    expect(normalizeEmail(raw)).toBe(stored);
    expect(isEmailAddress(stored)).toBe(true);
  });
});

describe("normalizeEmail keeps the older rule for matching", () => {
  it.each(["x@y..id", "a@b.i", "a..b@b.id", "x@b_c.id"])("still reads a stored %j", (stored) => {
    expect(normalizeEmail(stored)).toBe(stored);
  });

  it.each(["a@b", "a b@c.id", "a@b@c.id", "@b.id", "x@", ""])("still refuses %j", (raw) => {
    expect(normalizeEmail(raw)).toBeNull();
  });
});
