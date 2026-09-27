/** Keys Servana writes (merchants/<id>/dishes/..., merchants/<id>/brand/...); nothing else is served. */
const MEDIA_KEY = /^merchants\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/[A-Za-z0-9_-]+\.(?:webp|png|jpe?g|gif|avif|svg)$/;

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
 * Response headers for a served file. The type comes from the key, not the bucket, and scripts
 * never run, so an SVG cannot act as a page on Servana's own domain.
 */
export function mediaHeaders(key: string, upstream: Headers): Headers {
  const extension = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  const headers = new Headers({
    "content-type": TYPES[extension] ?? "application/octet-stream",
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
