import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("shift close note limit (#362)", () => {
  it("lets the cashier type no more than the server accepts", () => {
    const server = /const note = optional\(string\(\{ max: (\d+) \}\)\)/.exec(read("src/server/counter/commands.ts"));
    expect(server).not.toBeNull();
    const screen = /value=\{note\} maxLength=\{(\d+)\}/.exec(read("src/components/counter/ShiftScreen.tsx"));
    expect(screen?.[1]).toBe(server![1]);
  });
});
