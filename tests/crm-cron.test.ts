import { describe, expect, it } from "vitest";
import { cronAuthorized } from "@/server/crm-bridge/cron";

const SECRET = "s".repeat(24) + "-crm-cron-test";

describe("CRM tick authorization", () => {
  it("accepts only the configured bearer secret", () => {
    expect(cronAuthorized(`Bearer ${SECRET}`, SECRET)).toBe(true);
    expect(cronAuthorized(`Bearer ${SECRET}x`, SECRET)).toBe(false);
    expect(cronAuthorized(SECRET, SECRET)).toBe(false);
    expect(cronAuthorized(null, SECRET)).toBe(false);
  });

  it("stays closed without a long enough secret", () => {
    expect(cronAuthorized("Bearer ", "")).toBe(false);
    expect(cronAuthorized("Bearer ", undefined)).toBe(false);
    expect(cronAuthorized("Bearer short", "short")).toBe(false);
  });
});
