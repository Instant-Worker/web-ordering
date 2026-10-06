/**
 * The link back to a merchant's own site that guests see in the header (ESB's "Back URL"). Only an
 * https address with a real host and no login in it is accepted, so the link can never run script
 * (`javascript:`, `data:`) or downgrade the guest to plain http. Pure, so Studio, the server and the
 * guest page check it the same way.
 */

export const BACK_URL_MAX = 300;

export type BackUrlCheck = { ok: true; url: string } | { ok: false; problem: "https" | "invalid" | "length" };

export function checkBackUrl(raw: string): BackUrlCheck {
  const value = raw.trim();
  if (value.length > BACK_URL_MAX) return { ok: false, problem: "length" };
  if (!/^https:\/\//i.test(value)) return { ok: false, problem: /^[a-z][a-z0-9+.-]*:/i.test(value) ? "https" : "invalid" };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, problem: "invalid" };
  }
  if (url.protocol !== "https:" || !url.hostname.includes(".") || url.username || url.password || /\s/.test(value)) {
    return { ok: false, problem: "invalid" };
  }
  // The parser's form: "HTTPS://Example.COM" becomes "https://example.com/", which is what the database
  // constraint (a case-sensitive 'https://%') and the guest page expect. It can grow by a slash or an
  // escape, so the length is checked again.
  const normalised = url.href;
  if (normalised.length > BACK_URL_MAX) return { ok: false, problem: "length" };
  return { ok: true, url: normalised };
}

/** What the guest page shows for a stored Back URL: the address and its host without "www.", or nothing. */
export function backLink(value: string | null | undefined): { href: string; host: string } | null {
  if (!value) return null;
  const checked = checkBackUrl(value);
  if (!checked.ok) return null;
  const url = new URL(checked.url);
  return { href: url.href, host: url.hostname.replace(/^www\./, "") };
}
