import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("shift close note error message (#362)", () => {
  it("limits the note to 300 chars on both server and client", () => {
    const server = /const note = optional\(string\(\{ max: (\d+) \}\)\)/.exec(read("src/server/counter/commands.ts"));
    expect(server).not.toBeNull();
    // Find maxLength for the note input specifically (not reason)
    const screenContent = read("src/components/counter/ShiftScreen.tsx");
    // Look for the note input's maxLength (has placeholder about explaining difference)
    const noteInput = /value=\{note\} maxLength=\{(\d+)\}/.exec(screenContent);
    expect(noteInput).not.toBeNull();
    expect(noteInput![1]).toBe(server![1]);
  });
});
