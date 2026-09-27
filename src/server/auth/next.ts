/** Only an invite page may be the next stop after signing in; anything else goes to Studio's home. */
export function safeNext(next: string): string {
  return /^\/admin\/(?:invite|platform-invite)\/[A-Za-z0-9_-]{20,100}$/.test(next) ? next : "/admin";
}
