/**
 * Keys Servana writes: under `merchants/<id>/` (dish photos: `<uuid>.webp`, plus `<uuid>.still.webp`
 * for the still frame of an animated photo; brand images `brand/<uuid>.<ext>`; store covers
 * `stores/<store>/<uuid>.<ext>`; promo banners `banners/<uuid>.webp`), and the WhatsApp menu book
 * under `menu-books/<merchant>/<store>/<fingerprint>-<n>.png` (ROB-14). Segments are plain
 * `[A-Za-z0-9_-]` at any depth; the only dot allowed before the extension is the `.still` suffix, so
 * no segment can be `.` or `..`. Extensions are matched in lowercase because every writer produces
 * them in lowercase.
 */
const MEDIA_KEY = /^(?:merchants|menu-books)\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/[A-Za-z0-9_-]+(?:\.still)?\.(webp|png|jpe?g|gif|avif|svg)$/;

export function isMediaKey(key: string): boolean {
  return MEDIA_KEY.test(key);
}

const TYPES: Record<string, string> = {
  webp: "image/webp",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
};

/**
 * The content type for a key that passed `isMediaKey`. An extension the allowlist admits but TYPES
 * forgets is served as a download instead of failing the request.
 */
function mediaType(key: string): string {
  const extension = MEDIA_KEY.exec(key)?.[1];
  return (extension && TYPES[extension]) || "application/octet-stream";
}

/**
 * Response headers for a served file. The type comes from the key, not the bucket, and scripts
 * never run, so an SVG cannot act as a page on Servana's own domain.
 */
export function mediaHeaders(key: string, upstream: Headers): Headers {
  const headers = new Headers({
    "content-type": mediaType(key),
    // Keys are random per upload, so a file never changes.
    "cache-control": "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  for (const name of ["etag", "last-modified", "content-length"]) {
    const value = upstream.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}
