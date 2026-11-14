export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** last_seen_at is refreshed at most this often, to keep page loads from writing on every request. */
export const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
export const LOCKOUT_MAX_FAILURES = 5;
/**
 * What Studio and Counter say to a locked account. The window rolls from the latest failures, so a fixed
 * "15 menit lagi" can be wrong; the sentence promises no number (review 5568918238 of #384).
 */
export const LOCKOUT_MESSAGE = "Terlalu banyak percobaan gagal. Tunggu beberapa menit, lalu coba lagi.";

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Failures since the last success inside the window decide the lockout. */
export function isLockedOut(
  attempts: { succeeded: boolean; attemptedAt: Date }[],
  now: Date,
): boolean {
  const windowStart = now.getTime() - LOCKOUT_WINDOW_MS;
  let failures = 0;
  for (const attempt of [...attempts].sort((a, b) => b.attemptedAt.getTime() - a.attemptedAt.getTime())) {
    if (attempt.attemptedAt.getTime() < windowStart || attempt.succeeded) break;
    failures += 1;
  }
  return failures >= LOCKOUT_MAX_FAILURES;
}

/** Merchant finance permissions never come from the platform-admin shortcut (ADR-113): only an explicit grant counts. */
export const isFinancePermission = (permission: string) => permission.startsWith("finance.");

export function hasPermission(
  access: { isPlatformAdmin?: boolean; permissions: ReadonlySet<string> },
  permission: string,
): boolean {
  if (access.permissions.has(permission)) return true;
  return access.isPlatformAdmin === true && !isFinancePermission(permission);
}
