import { StorageError, getObjectStorage } from "@/server/storage/object-storage";
import { isMediaKey, mediaHeaders } from "@/server/storage/media";

/**
 * Dish photos and brand images, read from the bucket with the server's own key and passed through
 * (ADR-013). For storage that refuses anonymous reads, such as Garage: set STORAGE_PUBLIC_BASE_URL
 * to this route's address, e.g. https://servana.example.com/media.
 */
export async function GET(request: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const storage = getObjectStorage();
  const key = (await params).key.join("/");
  if (!storage || !isMediaKey(key)) return new Response("Not found", { status: 404 });

  const conditional = new Headers();
  const etag = request.headers.get("if-none-match");
  if (etag) conditional.set("if-none-match", etag);
  try {
    const upstream = await storage.read(key, conditional);
    if (!upstream) return new Response("Not found", { status: 404 });
    return new Response(upstream.status === 304 ? null : upstream.body, {
      status: upstream.status === 304 ? 304 : 200,
      headers: mediaHeaders(key, upstream.headers),
    });
  } catch (error) {
    if (error instanceof StorageError) return new Response("Storage unavailable", { status: 502 });
    throw error;
  }
}
