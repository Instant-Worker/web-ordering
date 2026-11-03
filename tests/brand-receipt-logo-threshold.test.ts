import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { processBrandImage } from "@/server/brand/images";

vi.mock("server-only", () => ({}));

/**
 * Test cases for Issue #410: Brand receipt logo loses medium-color parts (fixed threshold 150)
 * or becomes solid black box.
 * 
 * These tests MUST fail before the fix and pass after.
 * They are included in the same PR as the fix (not a separate PR).
 */

describe("brand receipt logo threshold (Issue #410)", () => {
  const png = async (width: number, height: number, draws: { color: [number, number, number]; x: number; y: number; w: number; h: number }[]) => {
    const base = sharp({
      create: { width, height, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 255 } }
    });
    const composites = await Promise.all(draws.map(async d => ({
      input: await sharp({
        create: { width: d.w, height: d.h, channels: 4, background: { r: d.color[0], g: d.color[1], b: d.color[2], alpha: 255 } }
      }).png().toBuffer(),
      gravity: "centre" as const,
      left: d.x,
      top: d.y
    })));
    return base.composite(composites).png().toBuffer();
  };

  it("preserves orange circle (luminance ~160) on white background — currently loses it at threshold 150", async () => {
    // Orange #d89245 (216,146,69) luminance ~160 > 150 -> becomes white (invisible)
    const buf = await png(800, 300, [{ color: [216, 146, 69], x: 0, y: 0, w: 200, h: 200 }]);
    const out = await processBrandImage(new Uint8Array(buf), "receipt");
    
    const { data } = await sharp(out.body).greyscale().raw().toBuffer({ resolveWithObject: true });
    const unique = new Set(data);
    
    // After fix: should have BOTH black (0) and white (255) - orange becomes black, background white
    expect(unique.size).toBe(2);
    expect(unique.has(0)).toBe(true);   // orange circle -> black
    expect(unique.has(255)).toBe(true); // background -> white
  });

  it("separates red background (#c83c3c) and blue text (#1e1ec8) — currently becomes solid black box", async () => {
    // Red (200,60,60) luminance ~90, Blue (30,30,200) luminance ~42
    // Both < 150 -> both become black (solid box)
    const buf = await png(800, 300, [
      { color: [200, 60, 60], x: 0, y: 0, w: 800, h: 300 },
      { color: [30, 30, 200], x: 0, y: 0, w: 600, h: 100 }
    ]);
    const out = await processBrandImage(new Uint8Array(buf), "receipt");
    
    const { data } = await sharp(out.body).greyscale().raw().toBuffer({ resolveWithObject: true });
    const unique = new Set(data);
    
    // After fix: should have BOTH black and white - text and background separated
    expect(unique.size).toBe(2);
    expect(unique.has(0)).toBe(true);
    expect(unique.has(255)).toBe(true);
  });

  it("preserves both orange circle and dark green text on white", async () => {
    // Orange #d89245 luminance ~160, Green #1f5c4b luminance ~67
    const buf = await png(800, 300, [
      { color: [216, 146, 69], x: 0, y: -30, w: 200, h: 200 },
      { color: [31, 92, 75], x: 0, y: 80, w: 400, h: 60 }
    ]);
    const out = await processBrandImage(new Uint8Array(buf), "receipt");
    
    const { data } = await sharp(out.body).greyscale().raw().toBuffer({ resolveWithObject: true });
    const unique = new Set(data);
    
    // Both should be visible: orange->black, green->black, background->white
    expect(unique.size).toBe(2);
    expect(unique.has(0)).toBe(true);
    expect(unique.has(255)).toBe(true);
  });

  it("outputs valid 2-color PNG within 384×160 for thermal printer", async () => {
    const buf = await png(800, 300, [{ color: [216, 146, 69], x: 0, y: 0, w: 200, h: 200 }]);
    const out = await processBrandImage(new Uint8Array(buf), "receipt");
    
    expect(out.contentType).toBe("image/png");
    expect(out.width).toBeLessThanOrEqual(384);
    expect(out.height).toBeLessThanOrEqual(160);
    
    const { data, info } = await sharp(out.body).greyscale().raw().toBuffer({ resolveWithObject: true });
    expect(new Set(data).size).toBeLessThanOrEqual(2);
  });
});
