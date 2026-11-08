import "server-only";
import type { ObjectStorage } from "@/server/storage/object-storage";

/*
 * Loads the dish photos a menu book of a photo style asks for (ROB-14). Photos are read from our own object storage with the
 * server's credentials, never fetched from an address, so a menu book cannot be made to call any other host. Each one is
 * cut down to a size the pages need and kept as a data address. A photo that is missing, too big or not an image is left
 * out, and its place shows the default picture.
 */

const MAX_PHOTOS = 150;
const MAX_BYTES = 8 * 1024 * 1024;
const SIDE = 720;
const PARALLEL = 6;

export async function loadMenuBookPhotos(storage: ObjectStorage, urls: readonly string[]): Promise<Map<string, string>> {
  const photos = new Map<string, string>();
  const queue = urls.slice(0, MAX_PHOTOS);
  const sharp = (await import("sharp")).default;
  const work = async () => {
    for (let url = queue.shift(); url !== undefined; url = queue.shift()) {
      try {
        const key = storage.keyFromUrl(url);
        if (!key) continue;
        const response = await storage.read(key);
        if (!response?.ok) continue;
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) continue;
        const jpeg = await sharp(bytes).rotate().resize({ width: SIDE, height: SIDE, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 78 }).toBuffer();
        photos.set(url, `data:image/jpeg;base64,${jpeg.toString("base64")}`);
      } catch {
        // One bad photo must not stop the book: its place shows the default picture.
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, work));
  return photos;
}
