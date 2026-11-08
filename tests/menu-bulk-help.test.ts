import { describe, expect, it } from "vitest";
import { BULK_COLUMN_HELP, BULK_ERROR_EXAMPLES, BULK_STATUS_LABEL, BULK_STATUS_LEGEND } from "@/lib/menu/bulk-help";
import { COLUMN_PERMISSION } from "@/server/menu/bulk/ops";

describe("bulk edit help text", () => {
  it("has a tooltip for every editable column, so no column is left unexplained", () => {
    const columns = Object.keys(COLUMN_PERMISSION);
    expect(Object.keys(BULK_COLUMN_HELP).sort()).toEqual(columns.sort());
  });

  it("explains each status in words and gives every example message a next step", () => {
    expect(Object.keys(BULK_STATUS_LEGEND).sort()).toEqual(Object.keys(BULK_STATUS_LABEL).sort());
    for (const example of BULK_ERROR_EXAMPLES) expect([example.message, example.why, example.next].every((text) => text.length > 10)).toBe(true);
  });
});
