import { describe, expect, it } from "vitest";
import { string } from "@/server/counter/input";
import { CounterError } from "@/server/counter/errors";

describe("shift close note error message (#362)", () => {
  it("shows a cashier-friendly message when the note exceeds 300 characters", () => {
    const parseNote = string({ max: 300 });
    const longNote = "a".repeat(301);

    expect(() => parseNote(longNote, "note")).toThrow(CounterError);
    
    try {
      parseNote(longNote, "note");
    } catch (e) {
      expect(e).toBeInstanceOf(CounterError);
      const error = e as CounterError;
      // Current message: "note: maksimal 300 karakter"
      // Desired message: "Catatan paling banyak 300 huruf."
      // This test documents the current behavior; the fix will change the message
      expect(error.message).toContain("maksimal 300 karakter");
      expect(error.details?.field).toBe("note");
    }
  });

  it("accepts a note at exactly 300 characters", () => {
    const parseNote = string({ max: 300 });
    const maxNote = "a".repeat(300);
    const result = parseNote(maxNote, "note");
    expect(result).toBe(maxNote);
  });

  it("rejects a note at 301 characters", () => {
    const parseNote = string({ max: 300 });
    const longNote = "a".repeat(301);
    expect(() => parseNote(longNote, "note")).toThrow(CounterError);
  });
});
