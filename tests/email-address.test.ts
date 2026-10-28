import { describe, expect, it } from "vitest";
import { isEmailAddress } from "@/lib/contact";
import { normalizeEmail } from "@/server/crm/contact";

/*
 * The shared email check (QA of #649): the browser (Poin saya) and the server (CRM's normalizeEmail, used
 * by Poin saya, checkout contacts, test customers and feedback) refuse the same addresses. QA found
 * `x@y..id` and `<b>x</b>@b.id` accepted and mailed.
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

describe("isEmailAddress and normalizeEmail", () => {
  it.each(REFUSED)("refuses %j", (raw) => {
    expect(isEmailAddress(raw)).toBe(false);
    expect(normalizeEmail(raw)).toBeNull();
  });

  it.each(ACCEPTED)("accepts %j", (raw, stored) => {
    expect(isEmailAddress(raw)).toBe(true);
    expect(normalizeEmail(raw)).toBe(stored);
  });
});
