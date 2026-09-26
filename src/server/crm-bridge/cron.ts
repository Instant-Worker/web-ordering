import { createHash, timingSafeEqual } from "node:crypto";

/** Minimum length of CRM_CRON_SECRET; a shorter one is treated as unset. */
export const CRON_SECRET_MIN_LENGTH = 32;

/**
 * Whether a request may run the CRM tick. The caller sends `Authorization: Bearer <CRM_CRON_SECRET>`.
 * Without a secret of at least 32 characters configured, nobody may, so an unset variable never
 * leaves the route open. Both sides are hashed first so the comparison takes the same time for any input.
 */
export function cronAuthorized(authorization: string | null, secret: string | undefined): boolean {
  if (!secret || secret.length < CRON_SECRET_MIN_LENGTH || !authorization?.startsWith("Bearer ")) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(authorization.slice("Bearer ".length)), digest(secret));
}
