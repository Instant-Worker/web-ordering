import type { MessagePurpose } from "./messaging";

type Env = Record<string, string | undefined>;

/*
 * What a CRM email carries besides the body staff wrote (#535):
 * - a footer with the sender's identity and why the customer gets it, and on a promo the unsubscribe link;
 * - on a promo, List-Unsubscribe with an https URL and List-Unsubscribe-Post (RFC 8058), which Gmail and
 *   Yahoo ask of bulk senders. No mailto: nothing reads mail sent to us, and a mailto nobody acts on is
 *   worse than none;
 * - a From that keeps CRM_EMAIL_FROM's address and only borrows the merchant's name.
 * Email is plain text for now; the HTML layout is designed separately and must escape what it shows.
 */

export interface EmailIdentity {
  /** The merchant's sender name (ADR-069). */
  senderName: string;
  address: string | null;
  contact: string | null;
}

export interface UnsubscribeLinks {
  /** The List-Unsubscribe target: one-click POST, and GET opens the page. */
  oneClick: string;
  /** The page in the footer, with confirm and undo. */
  page: string;
}

export interface BuiltEmail {
  text: string;
  headers: Record<string, string>;
}

/** A value for one line: control characters and line breaks become spaces, runs of spaces one. */
function oneLine(value: string | null | undefined, max = 200): string {
  return (value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** A header value as given; a line break in it would start a new header, so it is refused, not cleaned. */
export function headerSafe(value: string): string {
  if (/[\r\n\u0000]/.test(value)) throw new Error("Subjek atau header email berisi baris baru.");
  return value;
}

export interface FooterParts {
  /** The sender's name, then the address and contact when there are any, each one line. */
  identity: string[];
  /** Why the customer gets this email. */
  reason: string;
  /** The unsubscribe page, on a promo only. */
  unsubscribePage: string | null;
}

/**
 * The footer as parts, so the plain-text email here and the HTML layout designed separately show the
 * same identity, reason and link. Every part is one line of plain text; HTML must escape it.
 */
export function footerParts(input: { purpose: MessagePurpose; identity: EmailIdentity; unsubscribe: UnsubscribeLinks | null }): FooterParts {
  const name = oneLine(input.identity.senderName) || "kami";
  const identity = [name, oneLine(input.identity.address), oneLine(input.identity.contact)].filter(Boolean);
  if (input.purpose === "marketing") {
    if (!input.unsubscribe) throw new Error("Email promo wajib punya tautan berhenti langganan.");
    return { identity, reason: `Kamu menerima email ini karena setuju menerima promo dari ${name} lewat email.`, unsubscribePage: input.unsubscribe.page };
  }
  return { identity, reason: `Email ini dikirim karena kamu pelanggan ${name}.`, unsubscribePage: null };
}

/** The headers a promo needs (RFC 8058); none for an account email. */
export function unsubscribeHeaders(purpose: MessagePurpose, unsubscribe: UnsubscribeLinks | null): Record<string, string> {
  if (purpose !== "marketing") return {};
  if (!unsubscribe) throw new Error("Email promo wajib punya tautan berhenti langganan.");
  return { "List-Unsubscribe": headerSafe(`<${unsubscribe.oneClick}>`), "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}

/** The plain-text email: the body, then the footer after the "-- " signature separator mail apps fold away. */
export function buildEmail(input: { purpose: MessagePurpose; body: string; identity: EmailIdentity; unsubscribe: UnsubscribeLinks | null }): BuiltEmail {
  const footer = footerParts(input);
  const lines = [...footer.identity, footer.reason, ...(footer.unsubscribePage ? [`Berhenti terima email promo: ${footer.unsubscribePage}`] : [])];
  return { text: `${input.body.trimEnd()}\n\n-- \n${lines.join("\n")}`, headers: unsubscribeHeaders(input.purpose, input.unsubscribe) };
}

/** The two unsubscribe addresses for a token, or null unless the base is https (RFC 8058 asks for it). */
export function unsubscribeLinks(base: string, token: string): UnsubscribeLinks | null {
  if (!/^[A-Za-z0-9._-]+$/.test(token)) return null;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const root = url.origin;
  return { oneClick: `${root}/api/crm/email/unsubscribe/${token}`, page: `${root}/admin/email/berhenti/${token}` };
}

/**
 * Where the unsubscribe links point. The page is a Studio page, so Studio's host comes first, as in
 * `studioBaseUrl`: STUDIO_BASE_URL, else SITE_URL, else ORDER_BASE_URL. Only an https address counts; a
 * malformed or plain-http value is skipped for the next, so one typo does not hold every promo (#562).
 */
export function emailPublicBaseUrl(env: Env = process.env): string | null {
  for (const value of [env.STUDIO_BASE_URL, env.SITE_URL, env.ORDER_BASE_URL]) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    try {
      const url = new URL(trimmed);
      if (url.protocol === "https:") return url.origin;
    } catch {
      // A malformed value is skipped like a missing one.
    }
  }
  return null;
}

export interface Mailbox {
  name: string | null;
  address: string;
  domain: string;
}

const ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)$/;

/** One mailbox, `Name <address>` or a bare address; null for anything else, a list or a line break included. */
export function parseMailbox(value: string): Mailbox | null {
  const trimmed = value.trim();
  if (!trimmed || /[\r\n\u0000,]/.test(trimmed)) return null;
  const named = /^(.*?)\s*<([^<>]+)>$/.exec(trimmed);
  const rawAddress = (named ? named[2] : trimmed).trim().toLowerCase();
  if (!named && /[<>\s]/.test(rawAddress)) return null;
  const match = ADDRESS.exec(rawAddress);
  if (!match) return null;
  const name = named ? named[1].replace(/^"|"$/g, "").trim() || null : null;
  if (name && /[<>]/.test(name)) return null;
  return { name, address: rawAddress, domain: match[1] };
}

/**
 * The From header: the merchant's name on the address configured in CRM_EMAIL_FROM, so mail always
 * leaves from the domain verified with the provider. The name is quoted, with quotes, angle brackets,
 * backslashes and line breaks removed, so no merchant name can end the header or add an address.
 */
export function fromHeader(displayName: string | null, configuredFrom: string): string {
  const configured = parseMailbox(configuredFrom);
  if (!configured) throw new Error("CRM_EMAIL_FROM is not one valid address.");
  const name = oneLine(displayName, 100).replace(/["<>\\]/g, "").replace(/\s+/g, " ").trim() || configured.name;
  return name ? `"${name}" <${configured.address}>` : configured.address;
}
