import { describe, expect, it, vi } from "vitest";
import { PHOTO_MAX_BYTES, photoTooLarge } from "@/lib/menu/photo-upload";

vi.mock("server-only", () => ({}));
const { PHOTO_MAX_BYTES: SERVER_MAX } = await import("@/server/menu/photo");

// #263: a photo still at its original size is refused on the phone, with a sentence.
describe("photo size before a quick add is sent", () => {
  const form = (...sizes: number[]) => {
    const data = new FormData();
    data.set("name", "Nasi Goreng");
    for (const size of sizes) data.append("photo", new File([new Uint8Array(size)], "foto.jpg", { type: "image/jpeg" }));
    return data;
  };

  it("refuses a photo over the server's limit, from either the camera or the gallery input", () => {
    expect(photoTooLarge(form())).toBe(false);
    expect(photoTooLarge(form(0, 1_780_000))).toBe(false);
    expect(photoTooLarge(form(PHOTO_MAX_BYTES))).toBe(false);
    expect(photoTooLarge(form(0, PHOTO_MAX_BYTES + 1))).toBe(true);
  });

  it("uses the server's limit", () => {
    expect(PHOTO_MAX_BYTES).toBe(SERVER_MAX);
  });
});
