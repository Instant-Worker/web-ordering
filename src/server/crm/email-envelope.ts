import { renderEmailHtml, type EmailBrand, type EmailReward } from "@/lib/crm/email-html";
import { whatsAppRuns } from "@/lib/crm/whatsapp-text";
import { receiptDetailError, receiptDetailText, type ReceiptDetail } from "@/lib/crm/receipt-detail";
import type { MessagePurpose } from "./messaging";

type Env = Record<string, string | undefined>;

/*
 * What a CRM email carries besides the body staff wrote (#535):
 * - a footer with the sender's identity and why the customer gets it, and on a promo the unsubscribe link;
 * - on a promo, List-Unsubscribe with an https URL and List-Unsubscribe-Post (RFC 8058), which Gmail and
 *   Yahoo ask of bulk senders. No mailto: nothing reads mail sent to us, and a mailto nobody acts on is
 *   worse than none;
 * - a From that keeps CRM_EMAIL_FROM's address and only borrows the merchant's name.
 * The HTML part (#539) is `renderEmailHtml`, built by `composeEmail` below from the same footer parts,
 * so both parts name the same sender, reason and unsubscribe page. The HTML escapes what it shows.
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
export function footerParts(input: { purpose: MessagePurpose; identity: EmailIdentity; unsubscribe: UnsubscribeLinks | null; reason?: string | null }): FooterParts {
  const name = oneLine(input.identity.senderName) || "kami";
  const identity = [name, oneLine(input.identity.address), oneLine(input.identity.contact)].filter(Boolean);
  if (input.purpose === "marketing") {
    if (!input.unsubscribe) throw new Error("Email promo wajib punya tautan berhenti langganan.");
    return { identity, reason: `Kamu menerima email ini karena setuju menerima promo dari ${name} lewat email.`, unsubscribePage: input.unsubscribe.page };
  }
  return { identity, reason: oneLine(input.reason, 300) || `Email ini dikirim karena kamu pelanggan ${name}.`, unsubscribePage: null };
}

/** The headers a promo needs (RFC 8058); none for an account email. */
export function unsubscribeHeaders(purpose: MessagePurpose, unsubscribe: UnsubscribeLinks | null): Record<string, string> {
  if (purpose !== "marketing") return {};
  if (!unsubscribe) throw new Error("Email promo wajib punya tautan berhenti langganan.");
  return { "List-Unsubscribe": headerSafe(`<${unsubscribe.oneClick}>`), "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}

/** The plain-text email: the body, then the footer after the "-- " signature separator mail apps fold away. */
export function buildEmail(input: { purpose: MessagePurpose; body: string; identity: EmailIdentity; unsubscribe: UnsubscribeLinks | null; reason?: string | null }): BuiltEmail {
  const footer = footerParts(input);
  const lines = [...footer.identity, footer.reason, ...(footer.unsubscribePage ? [`Berhenti terima email promo: ${footer.unsubscribePage}`] : [])];
  return { text: `${input.body.trimEnd()}\n\n-- \n${lines.join("\n")}`, headers: unsubscribeHeaders(input.purpose, input.unsubscribe) };
}

/** The colours an email wears when the merchant has saved no brand: Studio's default green. */
const DEFAULT_PRIMARY = "#0b6477";

/** The brand an HTML email wears: the merchant's main brand, else its sender name in the default colours. */
export function emailBrandOrDefault(brand: EmailBrand | null | undefined, senderName: string): EmailBrand {
  return (
    brand ?? {
      name: senderName,
      logoUrl: null,
      primary: DEFAULT_PRIMARY,
      primaryText: DEFAULT_PRIMARY,
      instagram: null,
      tiktok: null,
      whatsapp: null,
      websiteUrl: null,
      mapsUrl: null,
    }
  );
}

export interface ComposedEmail extends BuiltEmail {
  html: string;
}

/**
 * The whole email as it leaves (#539): the plain-text part and headers from `buildEmail`, and the HTML
 * part beside it with the same footer. A promo gets the "Pesan sekarang" button when the merchant has
 * an https ordering page; the reward, when the message has one, shows as the code card.
 */
export function composeEmail(input: {
  purpose: MessagePurpose;
  subject: string;
  body: string;
  identity: EmailIdentity;
  unsubscribe: UnsubscribeLinks | null;
  brand?: EmailBrand | null;
  orderUrl?: string | null;
  reward?: EmailReward | null;
  /** A struk: its detail goes under the sentence in the HTML and after it in the text, with a "Lihat struk" button. Refused when it lacks a number, total or link. */
  receipt?: ReceiptDetail | null;
  /**
   * "Kirim tes" (QA of #594): a promo as the customer gets it, footer and button included, but sent to
   * staff, so the unsubscribe words show without a link and without the one-click headers.
   */
  sample?: boolean;
  /**
   * An account email's own button, such as the link that confirms an address (#630). The HTML shows the
   * button (and `fallback`, a small link); the text part, which has no button, ends the body with the url.
   */
  button?: { label: string; url: string; note?: string | null; fallback?: string | null } | null;
  /** An account email's own footer reason in place of the default "pelanggan" line (#630: the address may not be a customer's yet). */
  reason?: string | null;
}): ComposedEmail {
  const purpose = input.purpose === "marketing" ? "marketing" : "transactional";
  // The text part shows *x* as plain words; only the HTML can make them bold (#599 S4).
  if (input.receipt) {
    const why = receiptDetailError(input.receipt);
    if (why) throw new Error(why);
  }
  const words = whatsAppRuns(input.body).map((run) => run.text).join("");
  // A struk's text part carries its detail and the link; its HTML gets the "Lihat struk" button.
  const button = input.button ?? (input.receipt ? { label: "Lihat struk", url: input.receipt.link, fallback: "Buka struk" } : null);
  const plain = input.receipt ? `${words.trimEnd()}\n\n${receiptDetailText(input.receipt)}` : input.button ? `${words.trimEnd()}\n\n${input.button.label}: ${input.button.url}` : words;
  let built: BuiltEmail;
  let footer: FooterParts;
  if (input.sample && purpose === "marketing" && !input.unsubscribe) {
    footer = { ...footerParts({ purpose, identity: input.identity, unsubscribe: { oneClick: "", page: "" } }), unsubscribePage: null };
    const lines = [...footer.identity, footer.reason, "Berhenti terima email promo: tautannya ada di email yang diterima pelanggan."];
    built = { text: `${plain.trimEnd()}\n\n-- \n${lines.join("\n")}`, headers: {} };
  } else {
    built = buildEmail({ ...input, body: plain });
    footer = footerParts(input);
  }
  const html = renderEmailHtml({
    brand: emailBrandOrDefault(input.brand, input.identity.senderName),
    subject: input.subject,
    body: input.body,
    reward: input.reward ?? null,
    receipt: input.receipt ?? null,
    button: button ?? (purpose === "marketing" && input.orderUrl ? { label: "Pesan sekarang", url: input.orderUrl } : null),
    footer,
    purpose,
    sample: input.sample,
    servanaLogoUrl: servanaEmailLogoUrl(),
  });
  return { ...built, html };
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

/** Servana's logo for an email, on the same public address the email's links use; null without an https base. */
export function servanaEmailLogoUrl(env: Env = process.env): string | null {
  const base = emailPublicBaseUrl(env);
  return base ? `${base}/brand/servana-email-560.png` : null;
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
