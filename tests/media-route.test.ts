import { describe, expect, it } from "vitest";
import { isMediaKey, mediaHeaders } from "@/server/storage/media";

describe("media keys", () => {
  it("serves the keys Servana writes", () => {
    expect(isMediaKey("merchants/4e0d0000-0000-4000-8000-000000000001/dishes/9a1b/2f3c-44.webp")).toBe(true);
    expect(isMediaKey("merchants/4e0d/brand/abc-123.png")).toBe(true);
    expect(isMediaKey("merchants/4e0d/stores/5f6a/cover-1.jpg")).toBe(true);
    // The still frame of an animated dish photo (src/server/menu/photos.ts), issue #64.
    expect(isMediaKey("merchants/4e0d0000-0000-4000-8000-000000000001/dishes/9a1b/2f3c-44.still.webp")).toBe(true);
    // The WhatsApp menu book (ROB-14) is written outside `merchants/`, and the route serves it by key alone.
    expect(isMediaKey("menu-books/4e0d/9a1b/89830291f8cb7569-1.png")).toBe(true);
  });

  it("refuses anything else", () => {
    expect(isMediaKey("merchants/../secrets.webp")).toBe(false);
    expect(isMediaKey("other/4e0d/photo.webp")).toBe(false);
    expect(isMediaKey("merchants/4e0d/dishes/photo.html")).toBe(false);
    expect(isMediaKey("merchants/4e0d/dishes/photo")).toBe(false);
    expect(isMediaKey("merchants//photo.webp")).toBe(false);
    expect(isMediaKey("merchants/4e0d/.hidden.webp")).toBe(false);
    expect(isMediaKey("merchants/4e0d/..webp")).toBe(false);
    expect(isMediaKey("merchants/4e0d/dishes/photo.other.webp")).toBe(false);
    expect(isMediaKey("merchants/4e0d/dishes/photo.still.still.webp")).toBe(false);
    expect(isMediaKey("merchants/4e0d/dishes/photo.WEBP")).toBe(false);
  });
});

describe("media headers", () => {
  it("takes the type from the key, keeps caching headers and blocks scripts", () => {
    const headers = mediaHeaders("merchants/a/brand/logo.svg", new Headers({ etag: '"abc"', "content-type": "text/html", "x-amz-meta": "x" }));
    expect(headers.get("content-type")).toBe("image/svg+xml");
    expect(headers.get("etag")).toBe('"abc"');
    expect(headers.get("x-amz-meta")).toBeNull();
    expect(headers.get("content-security-policy")).toContain("sandbox");
    expect(headers.get("cache-control")).toContain("immutable");
  });

  it("gives the still frame of an animation its image type", () => {
    expect(mediaHeaders("merchants/a/dishes/b/c.still.webp", new Headers()).get("content-type")).toBe("image/webp");
  });
});
