import { describe, expect, it } from "vitest";
import { CounterError } from "@/server/counter/errors";
import { array, date, dateTime, int, object, optional, parse, quantity, rupiah, string, uuid } from "@/server/counter/input";
import { businessDateAt } from "@/server/counter/time";

const fails = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(CounterError);
    return (error as CounterError).message;
  }
  throw new Error("expected a CounterError");
};

describe("Counter input parsing", () => {
  const order = object({ id: uuid, qty: int({ min: 1, max: 99 }), note: optional(string({ max: 10 })), items: array(uuid, { min: 1 }) });

  it("accepts a valid body and drops missing optional fields", () => {
    const id = "6f1e0000-0000-4000-8000-000000000001";
    expect(parse(order, { id: id.toUpperCase(), qty: 2, items: [id] })).toEqual({ id, qty: 2, items: [id] });
  });

  it("names the field that is wrong", () => {
    const id = "6f1e0000-0000-4000-8000-000000000001";
    expect(fails(() => parse(order, { id, qty: 1.5, items: [id] }))).toContain("qty");
    expect(fails(() => parse(order, { id, qty: 1, items: ["nope"] }))).toContain("items[0]");
    expect(fails(() => parse(order, { id, qty: 1, items: [id], extra: true }))).toContain("extra");
    expect(fails(() => parse(order, { id, qty: 1, items: [id], note: "a very long note" }))).toContain("note");
  });

  it("takes rupiah as whole numbers only", () => {
    expect(parse(rupiah, 125_000)).toBe(125_000);
    fails(() => parse(rupiah, 1000.5));
    fails(() => parse(rupiah, "1000"));
    fails(() => parse(rupiah, -1));
  });

  it("takes stock quantities with up to three decimals as exact strings", () => {
    expect(parse(quantity(), "2.5")).toBe("2.500");
    expect(parse(quantity(), 12)).toBe("12.000");
    expect(parse(quantity({ allowNegative: true }), "-0.25")).toBe("-0.250");
    fails(() => parse(quantity(), "1.2345"));
    fails(() => parse(quantity(), "-1"));
    fails(() => parse(quantity(), 0));
  });

  it("needs a timezone on device times and a real calendar date", () => {
    expect(parse(dateTime, "2026-09-26T10:00:00+07:00").toISOString()).toBe("2026-09-26T03:00:00.000Z");
    fails(() => parse(dateTime, "2026-09-26T10:00:00"));
    expect(parse(date, "2026-02-28")).toBe("2026-02-28");
    fails(() => parse(date, "2026-02-30"));
  });
});

describe("business date", () => {
  it("counts sales before the cutoff towards the evening before, in the store's timezone", () => {
    expect(businessDateAt(new Date("2026-09-26T01:30:00+07:00"), "Asia/Jakarta", "04:00:00")).toBe("2026-09-25");
    expect(businessDateAt(new Date("2026-09-26T04:00:00+07:00"), "Asia/Jakarta", "04:00:00")).toBe("2026-09-26");
    expect(businessDateAt(new Date("2026-09-25T23:59:00+07:00"), "Asia/Jakarta", "04:00")).toBe("2026-09-25");
    // 20:30 UTC is 03:30 in Makassar the next day, still before its cutoff.
    expect(businessDateAt(new Date("2026-09-25T19:30:00Z"), "Asia/Makassar", "04:00:00")).toBe("2026-09-25");
    expect(businessDateAt(new Date("2026-03-01T02:00:00+07:00"), "Asia/Jakarta", "04:00:00")).toBe("2026-02-28");
  });
});
