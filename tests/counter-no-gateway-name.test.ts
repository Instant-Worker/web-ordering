import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A merchant's online payments may run on Servana Pay or its own gateway account, so what the till shows never names one gateway (#1416).
describe("Counter words", () => {
  it("never name Midtrans in what staff read", () => {
    const dir = "src/components/counter";
    const found = readdirSync(dir)
      .filter((name) => name.endsWith(".tsx"))
      .filter((name) => readFileSync(join(dir, name), "utf8").split("\n").some((line) => /Midtrans/.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line) && !/\{\/\*/.test(line)));
    expect(found).toEqual([]);
  });
});
