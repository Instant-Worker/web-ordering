/**
 * Where sign-in may go next: an invite page, or a page of a merchant in Studio (`/admin/m/<slug>/…`,
 * with its query), so a link in the daily WhatsApp summary still opens that page once the owner has
 * signed in (#501, R-STU-14-06). Only same-site paths built from plain characters pass; the query
 * may also carry `+` (a form-encoded space) and `:` (a time), never `/` (#522). Anything else, the
 * platform console included, goes to Studio's home.
 */
export function safeNext(next: string): string {
  if (/^\/admin\/(?:invite|platform-invite)\/[A-Za-z0-9_-]{20,100}$/.test(next)) return next;
  if (next.length <= 300 && /^\/admin\/m\/[a-z0-9-]{1,64}(?:\/[A-Za-z0-9_-]+)*\/?(?:\?[A-Za-z0-9_\-=&.%+:]*)?$/.test(next)) return next;
  return "/admin";
}
