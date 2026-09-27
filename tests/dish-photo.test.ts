import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { ANIMATED_MAX_FRAMES, ANIMATED_TIDY_SIZE, PhotoError, TIDY_SIZE, processDishPhoto } = await import(
  "@/server/menu/photo"
);
const { S3ObjectStorage, readS3Config } = await import("@/server/storage/object-storage");

/** A plain JPEG, optionally tagged with a camera orientation and GPS-bearing EXIF. */
async function jpeg(width: number, height: number, orientation?: number): Promise<Uint8Array> {
  let image = sharp({ create: { width, height, channels: 3, background: { r: 180, g: 120, b: 60 } } });
  if (orientation) image = image.withMetadata({ orientation, exif: { IFD0: { Make: "TestCam" } } });
  return new Uint8Array(await image.jpeg().toBuffer());
}

/** An animated GIF of solid frames, each shown for 200 ms. */
async function gif(frames: number, width = 400, height = 300): Promise<Uint8Array> {
  const colours = ["#c05030", "#30a050", "#3050c0"];
  const images = await Promise.all(
    Array.from({ length: frames }, (_, i) =>
      sharp({ create: { width, height, channels: 3, background: colours[i % colours.length] } }).png().toBuffer(),
    ),
  );
  const joined = frames === 1 ? sharp(images[0]) : sharp(images, { join: { animated: true } });
  return new Uint8Array(await joined.gif({ delay: Array(frames).fill(200), loop: 0 }).toBuffer());
}

describe("processDishPhoto", () => {
  it("tidies into a square WebP", async () => {
    const result = await processDishPhoto(await jpeg(2000, 1200), { tidy: true });
    expect(result).toMatchObject({ contentType: "image/webp", width: TIDY_SIZE, height: TIDY_SIZE });
    expect((await sharp(result.body).metadata()).format).toBe("webp");
  });

  it("straightens a photo by its camera orientation before cropping", async () => {
    // Orientation 6: stored landscape, shown portrait. Kept as shot, it must come out portrait.
    const result = await processDishPhoto(await jpeg(1600, 900, 6), { tidy: false });
    expect(result.height).toBeGreaterThan(result.width);
  });

  it("keeps the shape of an untidied photo and never enlarges it", async () => {
    const small = await processDishPhoto(await jpeg(800, 600), { tidy: false });
    expect([small.width, small.height]).toEqual([800, 600]);
    const large = await processDishPhoto(await jpeg(3200, 1800), { tidy: false });
    expect([large.width, large.height]).toEqual([1600, 900]);
  });

  it("drops camera metadata", async () => {
    const result = await processDishPhoto(await jpeg(1000, 800, 1), { tidy: true });
    expect((await sharp(result.body).metadata()).exif).toBeUndefined();
  });

  it("refuses files that are not photos, empty files and files over 10 MB", async () => {
    await expect(processDishPhoto(new TextEncoder().encode("bukan foto"), { tidy: true })).rejects.toThrow(PhotoError);
    await expect(processDishPhoto(new Uint8Array(), { tidy: true })).rejects.toThrow("Pilih foto dulu.");
    await expect(processDishPhoto(new Uint8Array(10 * 1024 * 1024 + 1), { tidy: true })).rejects.toThrow("10 MB");
    const tiff = new Uint8Array(await sharp({ create: { width: 4, height: 4, channels: 3, background: "#fff" } }).tiff().toBuffer());
    await expect(processDishPhoto(tiff, { tidy: true })).rejects.toThrow("belum didukung");
  });

  it("keeps a GIF's animation and timing as an animated WebP", async () => {
    const result = await processDishPhoto(await gif(3), { tidy: true });
    expect(result).toMatchObject({ animated: true, width: ANIMATED_TIDY_SIZE, height: ANIMATED_TIDY_SIZE });
    const metadata = await sharp(result.body).metadata();
    expect(metadata).toMatchObject({ format: "webp", pages: 3, loop: 0 });
    expect(metadata.delay).toEqual([200, 200, 200]);
  });

  it("adds a still first frame of the same size for reduced motion", async () => {
    const result = await processDishPhoto(await gif(3), { tidy: true });
    expect(result.still).toBeDefined();
    const still = await sharp(result.still!.body).metadata();
    expect(still).toMatchObject({ format: "webp", width: ANIMATED_TIDY_SIZE, height: ANIMATED_TIDY_SIZE });
    expect(still.pages ?? 1).toBe(1);
  });

  it("keeps an untidied animation's shape", async () => {
    const result = await processDishPhoto(await gif(2, 400, 300), { tidy: false });
    expect(result).toMatchObject({ animated: true, width: 400, height: 300 });
  });

  it("treats a one-frame GIF as a still photo", async () => {
    const result = await processDishPhoto(await gif(1), { tidy: true });
    expect(result).toMatchObject({ animated: false, width: TIDY_SIZE, height: TIDY_SIZE });
    expect(result.still).toBeUndefined();
  });

  it("refuses an animation longer than the frame limit", async () => {
    await expect(processDishPhoto(await gif(ANIMATED_MAX_FRAMES + 1, 16, 16), { tidy: true })).rejects.toThrow(
      "terlalu panjang",
    );
  });

  it("accepts a full-length clip at 800 x 800, and refuses frames that are too large with their own message", async () => {
    const full = await processDishPhoto(await gif(ANIMATED_MAX_FRAMES, 800, 800), { tidy: true });
    expect(full).toMatchObject({ animated: true, width: ANIMATED_TIDY_SIZE, height: ANIMATED_TIDY_SIZE });
    await expect(processDishPhoto(await gif(2, 1200, 1000), { tidy: true })).rejects.toThrow("Ukuran animasi terlalu besar");
  }, 30_000);
});

describe("object storage settings", () => {
  const env = {
    STORAGE_S3_ENDPOINT: "https://minio.example.com/",
    STORAGE_S3_BUCKET: "servana",
    STORAGE_S3_ACCESS_KEY: "key",
    STORAGE_S3_SECRET_KEY: "secret",
  } as unknown as NodeJS.ProcessEnv;

  it("is off until endpoint, bucket and both keys are set", () => {
    expect(readS3Config({} as NodeJS.ProcessEnv)).toBeNull();
    expect(readS3Config({ ...env, STORAGE_S3_SECRET_KEY: " " })).toBeNull();
  });

  it("serves from the bucket path unless a public base URL is given", () => {
    expect(readS3Config(env)).toMatchObject({ region: "us-east-1", publicBaseUrl: "https://minio.example.com/servana" });
    expect(readS3Config({ ...env, STORAGE_PUBLIC_BASE_URL: "https://img.example.com/" })?.publicBaseUrl).toBe(
      "https://img.example.com/",
    );
  });

  it("maps a key to its public URL and back, and ignores foreign URLs", () => {
    const storage = new S3ObjectStorage({ ...readS3Config(env)!, publicBaseUrl: "https://img.example.com/" });
    const key = "merchants/m 1/dishes/d/x.webp";
    const url = storage.publicUrl(key);
    expect(url).toBe("https://img.example.com/merchants/m%201/dishes/d/x.webp");
    expect(storage.keyFromUrl(url)).toBe(key);
    expect(storage.keyFromUrl("https://elsewhere.example.com/merchants/x.webp")).toBeNull();
  });
});
