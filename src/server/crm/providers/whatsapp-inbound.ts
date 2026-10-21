/*
 * What an inbound WhatsApp message looks like once a provider's webhook is parsed, and how its body is
 * stored (ADR-065, ADR-073). OpenWA is the only provider (owner decision, 2026-10-21); its webhook is
 * read in ./openwa-inbound.ts.
 */

/** A message someone sent to our WhatsApp number. */
export interface InboundWhatsAppMessage {
  providerMessageId: string;
  /** E.164. */
  fromPhone: string;
  text: string;
  /** The provider's id of the number the message reached (OpenWA's session id). */
  channelId: string;
  /** False for a message we sent ourselves, echoed back by the provider. */
  fromCustomer: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const SECRET_KEY = /token|secret|signature|authorization|password|api[_-]?key/i;
/** Fields that may carry what someone wrote; their content is masked wherever they appear. */
const MESSAGE_KEY = /^(text|body|caption|content|message)$/i;
export const MASKED = "[disembunyikan]";

/**
 * The body as it is stored: keys that look like secrets are removed, and what someone wrote is masked
 * wherever it appears. `keep` names the one top-level field to keep as written: the parsed `text` of an
 * activation, so the keyword is on record. Every other message field, nested ones included (quoted or
 * earlier messages), is masked: other people's chats with the business are not ours to keep (review
 * of #347).
 */
export function redactWhatsAppInbound(body: unknown, { keep }: { keep: "text" | null }): unknown {
  const walk = (value: unknown, depth: number): unknown => {
    if (depth > 6) return "[nested]";
    if (Array.isArray(value)) return value.slice(0, 20).map((item) => walk(item, depth + 1));
    if (!isRecord(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_KEY.test(key)) continue;
      const kept = depth === 0 && key === keep;
      out[key] = !kept && MESSAGE_KEY.test(key) && typeof item === "string" ? MASKED : walk(item, depth + 1);
    }
    return out;
  };
  return walk(body, 0);
}
