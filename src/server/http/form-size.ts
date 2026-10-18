import "server-only";
import { headers } from "next/headers";

/**
 * Forms without files (sign-in, sign-up, password reset, invites, consent links) are a few kilobytes.
 * The server action body limit is app-wide and set for photo uploads (next.config.ts,
 * docs/principles/data-security.md), so these actions refuse a larger declared body themselves.
 * This stops an accidental oversize form; a request without Content-Length is not stopped by it
 * (D10).
 */
export const SMALL_FORM_MAX_BYTES = 1024 * 1024;

export const FORM_TOO_LARGE = "Isian terlalu besar. Muat ulang halaman, lalu coba lagi.";

/** Whether a request's declared Content-Length is over `max`. A missing header is left to the framework's limit. */
export function declaredTooLarge(contentLength: string | null, max = SMALL_FORM_MAX_BYTES): boolean {
  if (contentLength === null || contentLength.trim() === "") return false;
  const bytes = Number(contentLength);
  return !Number.isSafeInteger(bytes) || bytes < 0 || bytes > max;
}

/**
 * Whether this server action request is too large for a form without files. Checked first, before
 * the action reads `formData` or touches the database, so an oversize request costs no query.
 */
export async function smallFormTooLarge(): Promise<boolean> {
  return declaredTooLarge((await headers()).get("content-length"));
}
