import { describe, expect, it } from "vitest";
import { byDistance, distanceKm, formatKm } from "@/lib/ordering/distance";

// Approximate store locations, for the arithmetic only.
const tebet = { lat: -6.2262, lng: 106.8532 };
const bintaro = { lat: -6.2714, lng: 106.7246 };
const monas = { lat: -6.1754, lng: 106.8272 };

describe("store distance", () => {
  it("measures straight-line distance in kilometres", () => {
    expect(distanceKm(tebet, tebet)).toBe(0);
    // Tebet to Bintaro is about 15 km as the crow flies.
    expect(distanceKm(tebet, bintaro)).toBeGreaterThan(14);
    expect(distanceKm(tebet, bintaro)).toBeLessThan(16);
    expect(distanceKm(tebet, bintaro)).toBeCloseTo(distanceKm(bintaro, tebet), 9);
  });

  it("orders stores from the nearest and keeps stores without a location last, in their order", () => {
    const stores = [
      { code: "NOLOC1", lat: null, lng: null },
      { code: "BTR", ...bintaro },
      { code: "NOLOC2", lat: null, lng: null },
      { code: "TBT", ...tebet },
    ];
    const sorted = byDistance(stores, monas);
    expect(sorted.map((store) => store.code)).toEqual(["TBT", "BTR", "NOLOC1", "NOLOC2"]);
    expect(sorted[0].km).toBeGreaterThan(5);
    expect(sorted[2].km).toBeNull();
    // The input is left as it was.
    expect(stores[0].code).toBe("NOLOC1");
  });

  it("writes the distance the guest's way", () => {
    expect(formatKm(0.84, "id")).toBe("0,8");
    expect(formatKm(0.84, "en")).toBe("0.8");
    expect(formatKm(14.6, "id")).toBe("15");
  });
});
