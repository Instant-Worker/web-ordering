import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { ANIMATED_MAX_FRAMES, ANIMATED_MAX_OUTPUT_BYTES, ANIMATED_TIDY_SIZE, PHOTO_TARGET_BYTES, PhotoError, TIDY_SIZE, processDishPhoto } = await import(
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

/** Gradient with seeded noise, so the same bytes come out on every run; the more noise, the heavier the encode. */
async function noisy(width: number, height: number, amplitude: number): Promise<Uint8Array> {
  const raw = Buffer.alloc(width * height * 3);
  let seed = 12345;
  for (let i = 0; i < width * height; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = ((seed >>> 24) - 128) * amplitude;
    raw[i * 3] = Math.max(0, Math.min(255, 120 + (i % width) / 20 + noise));
    raw[i * 3 + 1] = Math.max(0, Math.min(255, 90 + i / width / 25 + noise));
    raw[i * 3 + 2] = Math.max(0, Math.min(255, 60 + noise));
  }
  return new Uint8Array(await sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 92 }).toBuffer());
}

describe("processDishPhoto", () => {
  it("keeps a photo at 1000 px within 150 KB, lowering quality from 75 toward 65 only when it has to", async () => {
    expect(TIDY_SIZE).toBe(1000);
    const light = await processDishPhoto(await noisy(1400, 1400, 0.01), { tidy: true });
    expect(light.body.byteLength).toBeLessThanOrEqual(PHOTO_TARGET_BYTES);
    // A heavy photo is kept (never refused) and comes out smaller than one pass at quality 75 would make it.
    const input = await noisy(1400, 1400, 0.3);
    const heavy = await processDishPhoto(input, { tidy: true });
    const atFirstStep = await sharp(input)
      .rotate()
      .resize(TIDY_SIZE, TIDY_SIZE, { fit: "cover", position: sharp.strategy.attention })
      .normalise({ lower: 1, upper: 99 })
      .sharpen({ sigma: 0.6 })
      .webp({ quality: 75, effort: 5, smartSubsample: true })
      .toBuffer();
    expect(heavy.body.byteLength).toBeLessThan(atFirstStep.byteLength);
  }, 30_000);

  it("tidies into a square WebP", async () => {
    const result = await processDishPhoto(await jpeg(2000, 1200), { tidy: true });
    expect(result).toMatchObject({ contentType: "image/webp", width: TIDY_SIZE, height: TIDY_SIZE });
    expect((await sharp(result.body).metadata()).format).toBe("webp");
  });

  it("leaves a low-contrast photo's brightness alone instead of stretching it (#939, #1117)", async () => {
    const w = 1200;
    const h = 900;
    const raw = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        raw[i] = 200 + Math.floor((x / w) * 20);
        raw[i + 1] = 210 + Math.floor((y / h) * 20);
        raw[i + 2] = 205;
      }
    }
    const flat = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg().toBuffer();
    const result = await processDishPhoto(flat, { tidy: true });
    const [r] = (await sharp(Buffer.from(result.body)).stats()).channels;
    expect(r!.min).toBeGreaterThan(150);
  });

  it("does not stretch a noisy low-contrast photo (#939, #1117)", async () => {
    // QA photo: std ~4/12/7 around 206/183/154. A few outlier pixels widen min..max past 40 although the photo is flat.
    const w = 1200;
    const h = 900;
    const raw = Buffer.alloc(w * h * 3);
    let seed = 7;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 2;
    const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
    for (let i = 0; i < w * h; i++) {
      const outlier = i % 5000 === 0 ? -80 : 0;
      raw[i * 3] = clamp(206 + rnd() * 6 + outlier);
      raw[i * 3 + 1] = clamp(183 + rnd() * 18 + outlier);
      raw[i * 3 + 2] = clamp(154 + rnd() * 10 + outlier);
    }
    const input = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
    const before = (await sharp(input).stats()).channels;
    const result = await processDishPhoto(input, { tidy: true });
    const after = (await sharp(Buffer.from(result.body)).stats()).channels;
    for (let c = 0; c < 3; c++) {
      expect(after[c]!.stdev).toBeLessThan(before[c]!.stdev * 2 + 3);
      expect(after[c]!.mean).toBeGreaterThan(before[c]!.mean - 15);
    }
  });

  /** A smooth pattern around `mean` with brightness swinging by `amp`, so its standard deviation is about amp / 2. */
  async function pattern(mean: number, amp: number): Promise<Buffer> {
    const w = 1200;
    const h = 900;
    const raw = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = mean + amp * Math.sin(x / 90) * Math.cos(y / 70);
        const i = (y * w + x) * 3;
        raw[i] = Math.min(255, v + 10);
        raw[i + 1] = v;
        raw[i + 2] = v - 20;
      }
    }
    return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  }
  /** A left-to-right ramp from `low` to `high`, a plain photo that uses most but not all of the scale. */
  async function ramp(low: number, high: number): Promise<Buffer> {
    const w = 1200;
    const h = 900;
    const raw = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) raw.fill(Math.round(low + ((high - low) * x) / w), (y * w + x) * 3, (y * w + x) * 3 + 3);
    }
    return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  }
  const luma = async (image: Uint8Array | Buffer) => (await sharp(Buffer.from(image)).greyscale().stats()).channels[0]!;

  it("keeps a hazy bright photo's brightness although its spread passes a standard deviation of 20 (#939, #1117)", async () => {
    const input = await pattern(200, 45);
    const before = await luma(input);
    expect(before.stdev).toBeGreaterThan(20);
    const after = await luma((await processDishPhoto(input, { tidy: true })).body);
    expect(after.mean).toBeGreaterThan(before.mean - 15);
    expect(after.stdev).toBeLessThan(before.stdev * 1.5);
  });

  it("still stretches a photo whose brightness spans most of the scale", async () => {
    const input = await ramp(10, 245);
    const before = await luma(input);
    const after = await luma((await processDishPhoto(input, { tidy: true })).body);
    expect(after.stdev).toBeGreaterThan(before.stdev * 1.05);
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

  it("stores the length of one loop from the frame delays, for the guest's stop-after-loops timer", async () => {
    const result = await processDishPhoto(await gif(3), { tidy: true });
    expect(result.durationMs).toBe(600);
    expect((await processDishPhoto(await jpeg(800, 600), { tidy: true })).durationMs).toBeUndefined();
  });

  it("caps an animation at 48 frames and 480 px", async () => {
    expect([ANIMATED_MAX_FRAMES, ANIMATED_TIDY_SIZE]).toEqual([48, 480]);
    await expect(processDishPhoto(await gif(49, 16, 16), { tidy: true })).rejects.toThrow("Maksimal 48 frame");
  });

  it("refuses an animation that stays over 800 KB after the lowest quality step", async () => {
    expect(ANIMATED_MAX_OUTPUT_BYTES).toBe(800 * 1024);
    // Random pixels do not compress, so no quality step can bring 48 of them under the limit.
    const frames = await Promise.all(
      Array.from({ length: ANIMATED_MAX_FRAMES }, () =>
        sharp(randomBytes(480 * 480 * 3), { raw: { width: 480, height: 480, channels: 3 } }).png().toBuffer(),
      ),
    );
    const heavy = new Uint8Array(
      await sharp(frames, { join: { animated: true } }).webp({ quality: 20, delay: Array(ANIMATED_MAX_FRAMES).fill(83), loop: 0 }).toBuffer(),
    );
    expect(heavy.byteLength).toBeLessThan(10 * 1024 * 1024);
    await expect(processDishPhoto(heavy, { tidy: true })).rejects.toThrow("terlalu berat");
  }, 60_000);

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
