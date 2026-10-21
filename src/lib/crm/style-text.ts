/**
 * Rules for a message text the owner edits in Studio › Kirim pesan › Isi pesan (#539, ADR-069 as
 * amended). Pure, so the editor refuses a text with the same words the server does.
 */

export type StyleTextChannel = "whatsapp" | "email";

/** The most characters a text may have: WhatsApp's template limit, kept for email too. */
export const STYLE_TEXT_MAX = 1024;
export const STYLE_SUBJECT_MAX = 150;

/** A variable the owner can insert, with the name the editor shows on its chip. */
export interface StyleVariable {
  key: string;
  label: string;
}

const NAMA = { key: "nama", label: "Nama tamu" };
const CABANG = { key: "cabang", label: "Nama pengirim" };

/** The chips per kind of message, in the order the editor shows them (pm-4). */
export const STYLE_VARIABLES = {
  promo: [NAMA, CABANG, { key: "hadiah", label: "Hadiah" }, { key: "kode_voucher", label: "Kode voucher" }, { key: "berlaku_sampai", label: "Berlaku sampai" }],
  first_order: [NAMA, CABANG],
  points_expiring: [NAMA, CABANG, { key: "poin_hangus", label: "Poin hangus" }, { key: "berlaku_sampai", label: "Berlaku sampai" }, { key: "poin", label: "Saldo poin" }],
  tier_upgraded: [NAMA, CABANG, { key: "tier", label: "Level" }, { key: "poin", label: "Saldo poin" }],
} as const satisfies Record<string, readonly StyleVariable[]>;

export type StyleVariableSet = keyof typeof STYLE_VARIABLES;

/** The chip set of a style key such as "promo.lapsed.santai" or "auto.tier_upgraded.formal". */
export function styleVariableSet(key: string): StyleVariableSet {
  const [group, kind] = key.split(".");
  if (group === "auto" && (kind === "first_order" || kind === "points_expiring" || kind === "tier_upgraded")) return kind;
  return "promo";
}

const ANY_PLACEHOLDER = /\{\{([^{}]*)\}\}/g;

/** Every {{…}} in the text, as written, in order of first use. */
export function placeholders(text: string): string[] {
  return [...new Set([...text.matchAll(ANY_PLACEHOLDER)].map((m) => m[1]!.trim()))];
}

export interface StyleTextInput {
  channel: StyleTextChannel;
  subject: string | null;
  body: string;
}

/**
 * Why this text cannot be saved, in the words the editor shows, or null when it can. The variables
 * are the style's own; a text must start and end with words, so the same text can still be
 * registered with Qontak or Meta (teks-pesan.md, "Aturan menulis").
 */
export function styleTextError(input: StyleTextInput, variables: readonly StyleVariable[]): string | null {
  const body = input.body.trim();
  const known = new Set(variables.map((v) => v.key));
  const texts = input.channel === "email" ? `${input.subject ?? ""} ${body}` : body;
  const unknown = placeholders(texts).find((key) => !known.has(key));
  if (unknown !== undefined) {
    const example = variables.find((v) => v.key === "berlaku_sampai") ?? variables[0]!;
    return `"${unknown.replace(/_/g, " ") || "{{ }}"}" tidak dikenal. Pakai tombol di bawah, misalnya "${example.label}".`;
  }
  if (/\{\{|\}\}/.test(texts.replace(ANY_PLACEHOLDER, ""))) return "Ada kurung kurawal yang tidak lengkap. Pakai tombol di bawah untuk menyisipkan data.";
  if (!body) return "Isi pesan belum diisi.";
  if (body.length > STYLE_TEXT_MAX) return `Isi pesan maksimal ${STYLE_TEXT_MAX.toLocaleString("id-ID")} huruf.`;
  if (/^\{\{/.test(body) || /\}\}$/.test(body)) return "Awali dan akhiri isi pesan dengan kata, bukan data yang disisipkan.";
  if (input.channel === "email") {
    const subject = input.subject?.trim() ?? "";
    if (!subject) return "Email perlu subjek.";
    if (subject.length > STYLE_SUBJECT_MAX) return `Subjek maksimal ${STYLE_SUBJECT_MAX} huruf.`;
  }
  return null;
}

/** Why a text cannot be edited here, or null when it can. */
export type StyleTextLock = "qontak" | "meta" | "registered" | null;

/**
 * Email texts are always editable. A WhatsApp text is editable only when the sender sends free text
 * (OpenWA, #527) and the row is not registered as a provider template: Qontak and Meta send only the
 * words they approved (owner decision 3 on #539).
 */
export function styleTextLock(input: {
  channel: StyleTextChannel;
  providerTemplateName: string | null;
  whatsAppProvider: "qontak" | "meta" | "openwa";
}): StyleTextLock {
  if (input.channel === "email") return null;
  if (input.whatsAppProvider !== "openwa") return input.whatsAppProvider;
  return input.providerTemplateName?.trim() ? "registered" : null;
}
