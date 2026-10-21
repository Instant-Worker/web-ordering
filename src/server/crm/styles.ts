import { sql } from "kysely";
import type { CrmConn } from "./db";
import { CrmError } from "./errors";
import { STYLE_VARIABLES, styleTextError, styleTextLock, styleVariableSet, type StyleTextChannel, type StyleTextLock } from "@/lib/crm/style-text";
import { getTemplate, validateTemplate, type AutomationTrigger, type MessagePurpose, type Template } from "./messaging";

/**
 * Message styles (#400, ADR-069). WhatsApp goes through OpenWA (ADR-073 as amended), which sends the
 * owner does not write a promo; they pick a style, and the name, sender, reward and dates fill the
 * blanks. Each style below is one template that must be registered word for word in the merchant's
 * rendered text, so a style is sent as written and needs no provider registration.
 * page. Copy reviewed by the PM CRM in the PR that added it (#400, answer 3; review on #438): final
 * Santai says "Kakak", Singkat uses no pronoun, Formal says "Anda".
 *
 * Variables: {{nama}} first name, {{cabang}} sender name (store, merchant or brand; ADR-069),
 * {{hadiah}} one sentence about the reward or an invitation without one (always after a full stop or
 * an exclamation mark, since it starts with a capital), {{poin_hangus}},
 * {{berlaku_sampai}} and {{tier}} for the account messages. Meta refuses a template that starts or
 * ends with a variable, so every body starts and ends with words.
 */

export type PromoKind = "lapsed" | "loyal" | "birthday" | "everyone";
export type PromoStyle = "santai" | "singkat" | "formal";
export type AutomationStyle = "santai" | "formal";

export interface MessageStyle {
  key: string;
  /** What the owner sees on the style chip and the admin sees in the set-up list. */
  label: string;
  purpose: MessagePurpose;
  body: string;
  /** The email subject (#539); the WhatsApp text has none. */
  subject: string;
}

export const PROMO_KINDS: readonly { key: PromoKind; label: string }[] = [
  { key: "lapsed", label: "Lama tidak datang" },
  { key: "loyal", label: "Pelanggan setia" },
  { key: "birthday", label: "Ulang tahun" },
  { key: "everyone", label: "Semua" },
];

export const STYLE_LABELS: Record<PromoStyle, string> = {
  santai: "Santai",
  singkat: "Singkat",
  formal: "Formal",
};

/**
 * The texts approved by the PM CRM on 20 Oct (#539, servana-design/pesan/teks-pesan.md, with the 8
 * changes of its review). Copied word for word; the file is the source when they change.
 */
const PROMO_BODIES: Record<PromoKind, Record<PromoStyle, string>> = {
  lapsed: {
    santai: "Halo Kak {{nama}}, udah lama nih nggak mampir ke {{cabang}}. {{hadiah}}. Ditunggu ya 👋",
    singkat: "Hai {{nama}}, sudah lama tidak ke {{cabang}}. {{hadiah}}. Sampai ketemu lagi ya.",
    formal: "Halo {{nama}}, sudah beberapa waktu Anda belum berkunjung ke {{cabang}}. {{hadiah}}. Kami tunggu kunjungan Anda berikutnya.",
  },
  loyal: {
    santai: "Halo Kak {{nama}}, makasih ya sudah sering mampir ke {{cabang}}. {{hadiah}}. Sampai ketemu lagi 🙌",
    singkat: "Hai {{nama}}, terima kasih sudah setia ke {{cabang}}. {{hadiah}}. Sampai ketemu.",
    formal: "Halo {{nama}}, terima kasih telah menjadi pelanggan setia {{cabang}}. {{hadiah}}. Sampai jumpa.",
  },
  birthday: {
    santai: "Selamat ulang tahun, Kak {{nama}}! Salam hangat dari {{cabang}}. {{hadiah}}. Semoga harinya seru 🎉",
    singkat: "Selamat ulang tahun, {{nama}}, dari {{cabang}}! {{hadiah}}. Sampai ketemu.",
    formal: "Selamat ulang tahun, {{nama}}. Kami di {{cabang}} turut berbahagia. {{hadiah}}. Semoga hari Anda menyenangkan.",
  },
  everyone: {
    santai: "Halo Kak {{nama}}, ada kabar baru dari {{cabang}} nih. {{hadiah}}. Ditunggu ya 👋",
    singkat: "Hai {{nama}}, ada kabar baru dari {{cabang}}. {{hadiah}}. Sampai ketemu lagi ya.",
    formal: "Halo {{nama}}, kami dari {{cabang}} ingin berbagi kabar. {{hadiah}}. Terima kasih.",
  },
};

/** Email subjects per style (teks-pesan.md). "Semua" has none there; its subject repeats the body's own news line. */
const PROMO_SUBJECTS: Record<PromoKind, Record<PromoStyle, string>> = {
  lapsed: {
    santai: "Kak {{nama}}, lama nggak ketemu",
    singkat: "Sudah lama tidak ke {{cabang}}, {{nama}}",
    formal: "Kami menunggu kunjungan Anda di {{cabang}}",
  },
  loyal: {
    santai: "Makasih sudah sering mampir, Kak {{nama}}",
    singkat: "Untuk pelanggan setia {{cabang}}",
    formal: "Terima kasih atas kesetiaan Anda",
  },
  birthday: {
    santai: "Selamat ulang tahun, Kak {{nama}}!",
    singkat: "Selamat ulang tahun, {{nama}}",
    formal: "Selamat ulang tahun dari {{cabang}}",
  },
  everyone: {
    santai: "Ada kabar baru dari {{cabang}}",
    singkat: "Kabar baru dari {{cabang}}",
    formal: "Kabar dari {{cabang}}",
  },
};

/**
 * The account messages of the Kirim pesan page, two styles each. Birthday and lapsed-customer
 * automations use the promo styles of the same kind, so one text serves both.
 */
type AccountTrigger = Exclude<AutomationTrigger, "birthday" | "inactive">;

const ACCOUNT_BODIES: Record<
  AccountTrigger,
  {
    label: string;
    bodies: Record<AutomationStyle, string>;
    subjects: Record<AutomationStyle, string>;
  }
> = {
  first_order: {
    label: "Terima kasih setelah pesanan pertama",
    bodies: {
      santai: "Halo Kak {{nama}}, makasih sudah pesan di {{cabang}}. Semoga cocok, sampai ketemu lagi ya 😊",
      formal: "Halo {{nama}}, terima kasih atas pesanan pertama Anda di {{cabang}}. Sampai jumpa kembali.",
    },
    subjects: {
      santai: "Makasih sudah pesan di {{cabang}}",
      formal: "Terima kasih atas pesanan Anda",
    },
  },
  points_expiring: {
    label: "Poin mau hangus",
    // teks-pesan.md adds "atau lewat {{link}}" (Poin saya); that variable comes later (#539 scope), so
    // until then the till is the one place named.
    bodies: {
      santai:
        "Halo Kak {{nama}}, *{{poin_hangus}} poin* Kakak di {{cabang}} hangus tanggal {{berlaku_sampai}}. Sayang kalau nggak dipakai. Tukar di kasir sebelum hangus ya.",
      formal:
        "Halo {{nama}}, *{{poin_hangus}} poin* Anda di {{cabang}} akan hangus pada {{berlaku_sampai}}. Anda dapat menukarkannya di kasir sebelum tanggal tersebut.",
    },
    subjects: {
      santai: "{{poin_hangus}} poin Kakak hangus {{berlaku_sampai}}",
      formal: "{{poin_hangus}} poin Anda akan hangus pada {{berlaku_sampai}}",
    },
  },
  tier_upgraded: {
    label: "Naik level",
    bodies: {
      santai: "Selamat, Kak {{nama}}! Sekarang Kakak sudah level *{{tier}}* di {{cabang}}. Makasih sudah sering mampir 🎉",
      formal: "Selamat, {{nama}}. Anda kini berada di level *{{tier}}* di {{cabang}}. Terima kasih atas kunjungan Anda.",
    },
    subjects: {
      santai: "Kakak naik ke level {{tier}}",
      formal: "Anda kini level {{tier}}",
    },
  },
};

/**
 * The WhatsApp receipt (#402, teks-pesan.md section 3): transactional, no promo, and no {{nama}},
 * since the cashier often types only the number. Santai or Formal follows the merchant's first-order
 * thank-you message.
 */
const RECEIPT_BODIES: Record<AutomationStyle, string> = {
  santai: "Makasih sudah mampir ke {{cabang}}! Struk pesanan {{no_pesanan}} ({{total}}) bisa dilihat di {{link}} ya.",
  formal: "Terima kasih atas pesanan Anda di {{cabang}}. Struk pesanan {{no_pesanan}} sebesar {{total}} dapat dilihat di {{link}}. Terima kasih.",
};

/** The approved email subject for both styles (teks-pesan.md section 3). */
const RECEIPT_SUBJECT = "Struk pesanan {{no_pesanan}} di {{cabang}}";

export const receiptStyleKey = (style: AutomationStyle) => `receipt.order.${style}`;

export const promoStyleKey = (kind: PromoKind, style: PromoStyle) => `promo.${kind}.${style}`;

/** The style an automation sends in. Santai and formal only; birthday and lapsed share the promo styles. */
export function automationStyleKey(trigger: AutomationTrigger, style: AutomationStyle): string {
  if (trigger === "birthday") return promoStyleKey("birthday", style);
  if (trigger === "inactive") return promoStyleKey("lapsed", style);
  return `auto.${trigger}.${style}`;
}

/** Every style, promo kinds first. The order is the set-up page's order. */
export const MESSAGE_STYLES: readonly MessageStyle[] = [
  ...PROMO_KINDS.flatMap(({ key: kind, label }) =>
    (Object.keys(STYLE_LABELS) as PromoStyle[]).map((style) => ({
      key: promoStyleKey(kind, style),
      label: `Promo ${label.toLowerCase()} · ${STYLE_LABELS[style]}`,
      purpose: "marketing" as const,
      body: PROMO_BODIES[kind][style],
      subject: PROMO_SUBJECTS[kind][style],
    })),
  ),
  ...(Object.entries(ACCOUNT_BODIES) as [AccountTrigger, (typeof ACCOUNT_BODIES)[AccountTrigger]][]).flatMap(([trigger, spec]) =>
    (Object.keys(spec.bodies) as AutomationStyle[]).map((style) => ({
      key: automationStyleKey(trigger, style),
      label: `Pesan otomatis ${spec.label.toLowerCase()} · ${STYLE_LABELS[style]}`,
      purpose: "transactional" as const,
      body: spec.bodies[style],
      subject: spec.subjects[style],
    })),
  ),
  ...(Object.keys(RECEIPT_BODIES) as AutomationStyle[]).map((style) => ({
    key: receiptStyleKey(style),
    label: `Struk digital · ${STYLE_LABELS[style]}`,
    purpose: "transactional" as const,
    body: RECEIPT_BODIES[style],
    subject: RECEIPT_SUBJECT,
  })),
];

export function findStyle(key: string): MessageStyle | null {
  return MESSAGE_STYLES.find((s) => s.key === key) ?? null;
}

/** A style's default email subject (#539); null for a key that is not a style. */
export function styleSubject(key: string): string | null {
  return findStyle(key)?.subject ?? null;
}

/**
 * The text a style row sends (#539, ADR-069 as amended). A text the merchant edited keeps its words,
 * and so does a row a provider approved: that provider sent only what it approved. Any
 * other row reads the catalogue's current default, so a new default reaches every merchant who never
 * changed the text, and nothing rewrites a stored row (the DEFAULTS rule).
 */
export function effectiveStyleText(row: {
  style_key: string | null;
  channel: string;
  subject: string | null;
  body: string;
  body_edited_at: Date | null;
  provider_template_name: string | null;
}): { subject: string | null; body: string } {
  const style = row.style_key ? findStyle(row.style_key) : null;
  if (!style || row.body_edited_at || row.provider_template_name?.trim()) return { subject: row.subject, body: row.body };
  return { subject: row.channel === "email" ? style.subject : null, body: style.body };
}

/**
 * The style's template row for this merchant and channel, made the first time it is needed with the
 * catalogue's text. A row's body is never rewritten here: what a provider approved is what was
 * saved, and what the merchant wrote stays theirs.
 */
export async function ensureStyleTemplate(db: CrmConn, merchantId: string, key: string, channel: StyleTextChannel = "whatsapp"): Promise<Template> {
  const style = findStyle(key);
  if (!style) throw new CrmError("Gaya pesan tidak dikenal.", "not_found");
  const subject = channel === "email" ? style.subject : null;
  validateTemplate({ name: style.label, channel, purpose: style.purpose, subject, body: style.body, providerTemplateName: null });
  await db
    .insertInto("crm_message_templates")
    .values({
      merchant_id: merchantId,
      name: style.label.slice(0, 80),
      channel,
      purpose: style.purpose,
      subject,
      body: style.body,
      style_key: key,
    })
    .onConflict((oc) => oc.columns(["merchant_id", "channel", "style_key"]).where("style_key", "is not", null).doNothing())
    .execute();
  const row = await db
    .selectFrom("crm_message_templates")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("channel", "=", channel)
    .where("style_key", "=", key)
    .executeTakeFirstOrThrow();
  return (await getTemplate(db, merchantId, row.id))!;
}

/** Every style with what this merchant has set up for it, for the platform's WhatsApp set-up page. */
/**
 * The body each style sends right now on one channel, keyed by style key:
 * the merchant's edit (or a provider-frozen text) where there is one, the
 * catalogue default otherwise. Previews read this so they show what the
 * guest receives (#555 review).
 */
export async function styleBodies(
  db: CrmConn,
  merchantId: string,
  channel: "whatsapp" | "email" = "whatsapp",
): Promise<Map<string, string>> {
  const rows = await db
    .selectFrom("crm_message_templates")
    .select(["style_key", "channel", "subject", "body", "body_edited_at", "provider_template_name"])
    .where("merchant_id", "=", merchantId)
    .where("channel", "=", channel)
    .where("style_key", "is not", null)
    .execute();
  const byKey = new Map(rows.map((r) => [r.style_key!, r]));
  return new Map(
    MESSAGE_STYLES.map((style) => {
      const row = byKey.get(style.key);
      return [style.key, row ? effectiveStyleText(row).body : style.body];
    }),
  );
}

/**
 * Keys of the styles that can reach WhatsApp now. OpenWA (ADR-073) sends the text as written, so no
 * style waits for a provider registration: every style is ready.
 */
export async function readyStyleKeys(_db: CrmConn, _merchantId: string, _needsProviderId = false): Promise<Set<string>> {
  return new Set(MESSAGE_STYLES.map((s) => s.key));
}

// ---------------------------------------------------------------- Editable texts (#539)

/** The WhatsApp sender. OpenWA is the only one (ADR-073), and it sends free text. */
export type StyleTextProvider = "openwa";

/** One style's text on one channel, as Studio › Kirim pesan › Isi pesan shows it. */
export interface StyleText {
  key: string;
  channel: StyleTextChannel;
  label: string;
  subject: string | null;
  body: string;
  defaultSubject: string | null;
  defaultBody: string;
  /** The merchant wrote this text; a new default does not replace it. */
  edited: boolean;
  lock: StyleTextLock;
}

const styleTextColumns = ["id", "style_key", "channel", "subject", "body", "body_edited_at", "provider_template_name"] as const;
type StyleTextRow = {
  style_key: string | null;
  channel: string;
  subject: string | null;
  body: string;
  body_edited_at: Date | null;
  provider_template_name: string | null;
};

function toStyleText(style: MessageStyle, channel: StyleTextChannel, row: StyleTextRow | undefined, _provider: StyleTextProvider): StyleText {
  const text = row ? effectiveStyleText(row) : { subject: channel === "email" ? style.subject : null, body: style.body };
  return {
    key: style.key,
    channel,
    label: style.label,
    subject: text.subject,
    body: text.body,
    defaultSubject: channel === "email" ? style.subject : null,
    defaultBody: style.body,
    edited: Boolean(row?.body_edited_at),
    lock: styleTextLock({ channel, providerTemplateName: row?.provider_template_name ?? null }),
  };
}

/** Every style's text on both channels for this merchant. */
export async function listStyleTexts(db: CrmConn, merchantId: string, provider: StyleTextProvider): Promise<StyleText[]> {
  const rows = await db
    .selectFrom("crm_message_templates")
    .select(styleTextColumns)
    .where("merchant_id", "=", merchantId)
    .where("style_key", "is not", null)
    .execute();
  const byKey = new Map(rows.map((r) => [`${r.channel}:${r.style_key}`, r]));
  return (["whatsapp", "email"] as const).flatMap((channel) =>
    MESSAGE_STYLES.map((style) => toStyleText(style, channel, byKey.get(`${channel}:${style.key}`), provider)),
  );
}

async function styleTextRow(db: CrmConn, merchantId: string, key: string, channel: StyleTextChannel) {
  const template = await ensureStyleTemplate(db, merchantId, key, channel);
  return db
    .selectFrom("crm_message_templates")
    .select(styleTextColumns)
    .where("merchant_id", "=", merchantId)
    .where("id", "=", template.id)
    .executeTakeFirstOrThrow();
}

const LOCK_MESSAGE: Record<Exclude<StyleTextLock, null>, string> = {
  registered: "Teks ini sudah didaftarkan ke penyedia WhatsApp sebelumnya, jadi kata-katanya dipertahankan. Hubungi admin Servana kalau perlu diubah.",
};

function styleOrThrow(key: string): MessageStyle {
  const style = findStyle(key);
  if (!style) throw new CrmError("Gaya pesan tidak dikenal.", "not_found");
  return style;
}

export interface StyleTextInput {
  key: string;
  channel: StyleTextChannel;
  subject: string | null;
  body: string;
}

/**
 * Saves the merchant's words for one style and channel. A text equal to the default is stored as
 * not edited, so the next default reaches it again; anything else keeps its words for good.
 */
export async function saveStyleText(
  db: CrmConn,
  merchantId: string,
  input: StyleTextInput,
  options: { provider: StyleTextProvider; now?: Date },
): Promise<StyleText> {
  const style = styleOrThrow(input.key);
  if (input.channel !== "whatsapp" && input.channel !== "email") throw new CrmError("Pilih WhatsApp atau email.");
  const error = styleTextError(input, STYLE_VARIABLES[styleVariableSet(style.key)]);
  if (error) throw new CrmError(error);
  const row = await styleTextRow(db, merchantId, style.key, input.channel);
  const lock = styleTextLock({ channel: input.channel, providerTemplateName: row.provider_template_name });
  if (lock) throw new CrmError(LOCK_MESSAGE[lock], "conflict");
  const now = options.now ?? new Date();
  const body = input.body.trim();
  const subject = input.channel === "email" ? input.subject!.trim() : null;
  const isDefault = body === style.body && (input.channel !== "email" || subject === style.subject);
  const saved = await db
    .updateTable("crm_message_templates")
    .set({ body, subject, body_edited_at: isDefault ? null : now, updated_at: now })
    .where("merchant_id", "=", merchantId)
    .where("id", "=", row.id)
    // A provider id entered meanwhile locks the row: never change approved words.
    .where(sql<boolean>`coalesce(trim(provider_template_name), '') = ''`)
    .returning(styleTextColumns)
    .executeTakeFirst();
  if (!saved) throw new CrmError(LOCK_MESSAGE.registered, "conflict");
  return toStyleText(style, input.channel, saved, options.provider);
}

/**
 * "Kembalikan ke teks awal": the row reads the default again. Returns the text it replaced, so the
 * editor can offer "Urungkan" by saving that text back.
 */
export async function resetStyleText(
  db: CrmConn,
  merchantId: string,
  input: { key: string; channel: StyleTextChannel },
  options: { provider: StyleTextProvider; now?: Date },
): Promise<{ previous: { subject: string | null; body: string }; text: StyleText }> {
  const style = styleOrThrow(input.key);
  const row = await styleTextRow(db, merchantId, style.key, input.channel);
  const lock = styleTextLock({ channel: input.channel, providerTemplateName: row.provider_template_name });
  if (lock) throw new CrmError(LOCK_MESSAGE[lock], "conflict");
  const previous = effectiveStyleText(row);
  const now = options.now ?? new Date();
  const saved = await db
    .updateTable("crm_message_templates")
    .set({ body: style.body, subject: input.channel === "email" ? style.subject : null, body_edited_at: null, updated_at: now })
    .where("merchant_id", "=", merchantId)
    .where("id", "=", row.id)
    .where(sql<boolean>`coalesce(trim(provider_template_name), '') = ''`)
    .returning(styleTextColumns)
    .executeTakeFirst();
  if (!saved) throw new CrmError(LOCK_MESSAGE.registered, "conflict");
  return { previous, text: toStyleText(style, input.channel, saved, options.provider) };
}
