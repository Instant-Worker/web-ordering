import { describe, expect, it } from "vitest";
import { payMode } from "../src/mode.ts";

describe("payMode", () => {
  it("is sandbox unless live is asked for", () => {
    expect(payMode({})).toBe("sandbox");
    expect(payMode({ PAY_ENVIRONMENT: "sandbox" })).toBe("sandbox");
    expect(payMode({ PAY_ENVIRONMENT: "live" })).toBe("live");
  });

  it("refuses an unknown value", () => {
    expect(() => payMode({ PAY_ENVIRONMENT: "prod" })).toThrow(/sandbox" or "live/);
  });

  it("does not start in production without live named, and never on sandbox there", () => {
    expect(() => payMode({ NODE_ENV: "production" })).toThrow(/needs PAY_ENVIRONMENT=live/);
    expect(() => payMode({ NODE_ENV: "production", PAY_ENVIRONMENT: "sandbox" })).toThrow(/needs PAY_ENVIRONMENT=live/);
    expect(payMode({ NODE_ENV: "production", PAY_ENVIRONMENT: "live" })).toBe("live");
  });
});
