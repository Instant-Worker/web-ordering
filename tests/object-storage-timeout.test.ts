import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { S3ObjectStorage } from "@/server/storage/object-storage";

const storage = new S3ObjectStorage({ endpoint: "https://s3.test", bucket: "b", region: "auto", accessKeyId: "k", secretAccessKey: "s", publicBaseUrl: "https://files.test" });

describe("S3ObjectStorage time limits", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not abort a read's body stream after the headers arrived", async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | null | undefined;
    vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
      seen = request.signal;
      return new Response("png", { status: 200 });
    }));
    await storage.read("a.png");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen?.aborted).toBe(false);
  });

  it("gives up on a read whose server never sends headers", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((request: Request) => new Promise((_, reject) => {
      if (request.signal.aborted) reject(new Error("aborted"));
      request.signal.addEventListener("abort", () => reject(new Error("aborted")));
    })));
    const pending = storage.read("a.png").catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(String(await pending)).toContain("Storage unreachable");
  });
});
