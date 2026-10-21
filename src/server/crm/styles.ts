import { sql } from "kysely";
import type { CrmConn } from "./db";
import { CrmError } from "./errors";
import { getTemplate, templateVariables, validateTemplate, type AutomationTrigger, type MessagePurpose, type Template } from "./messaging";

/**
 * Message styles (#400, ADR-069). WhatsApp through Qontak sends only templates Meta approved, so the
 * owner does not write a promo; they pick a style, and the name, sender, reward and dates fill the
 * blanks. Each style below is one template that must be registered word for word in the merchant's
 * Qontak account; the technical admin then enters its Qontak id on the platform's WhatsApp set-up
 * page. Copy reviewed by the PM CRM in the PR that added it (#400, answer 3; review on #438): final
 * for Qontak registration. Santai says "Kakak", Singkat uses no pronoun, Formal says "Anda".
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
}

export const PROMO_KINDS: readonly { key: PromoKind; label: string }[] = [
  { key: "lapsed", label: "Lama tidak datang" },
  { key: "loyal", label: "Pelanggan setia" },
  { key: "birthday", label: "Ulang tahun" },
  { key: "everyone", label: "Semua" },
];

export const STYLE_LABELS: Record<PromoStyle, string> = { santai: "Santai", singkat: "Singkat", formal: "Formal" };

const PROMO_BODIES: Record<PromoKind, Record<PromoStyle, string>> = {
  lapsed: {
    santai: "Halo {{nama}}, sudah lama nggak mampir ke {{cabang}}. Kami kangen! {{hadiah}}. Ditunggu ya.",
    singkat: "Hai {{nama}}, sudah lama tidak ke {{cabang}}. {{hadiah}}. Sampai ketemu lagi ya.",
    formal: "Halo {{nama}}, sudah beberapa waktu Anda belum berkunjung ke {{cabang}}. {{hadiah}}. Kami tunggu kedatangan Anda.",
  },
  loyal: {
    santai: "Halo {{nama}}, makasih sudah sering mampir ke {{cabang}}. {{hadiah}}. Sampai ketemu lagi ya.",
    singkat: "Hai {{nama}}, makasih sudah jadi pelanggan setia {{cabang}}. {{hadiah}}. Sampai ketemu lagi ya.",
    formal: "Halo {{nama}}, terima kasih atas kunjungan Anda selama ini di {{cabang}}. {{hadiah}}. Sampai jumpa.",
  },
  birthday: {
    santai: "Selamat ulang tahun, {{nama}}! Salam hangat dari {{cabang}}. {{hadiah}}. Semoga hari Kakak menyenangkan.",
    singkat: "Selamat ulang tahun, {{nama}}, dari {{cabang}}! {{hadiah}}. Sampai ketemu.",
    formal: "Selamat ulang tahun, {{nama}}. Kami di {{cabang}} turut berbahagia. {{hadiah}}. Sampai jumpa.",
  },
  everyone: {
    santai: "Halo {{nama}}, ada kabar baru dari {{cabang}}. {{hadiah}}. Ditunggu ya.",
    singkat: "Hai {{nama}}, ada kabar baru dari {{cabang}}. {{hadiah}}. Sampai ketemu lagi ya.",
    formal: "Halo {{nama}}, kami dari {{cabang}} ingin berbagi kabar. {{hadiah}}. Terima kasih.",
  },
};

/**
 * The account messages of the Kirim pesan page, two styles each. Birthday and lapsed-customer
 * automations use the promo styles of the same kind, so each text is registered in Qontak once.
 */
type AccountTrigger = Exclude<AutomationTrigger, "birthday" | "inactive">;

const ACCOUNT_BODIES: Record<AccountTrigger, { label: string; bodies: Record<AutomationStyle, string> }> = {
  first_order: {
    label: "Terima kasih setelah pesanan pertama",
    bodies: {
      santai: "Halo {{nama}}, makasih sudah pesan di {{cabang}}. Sampai ketemu lagi ya.",
      formal: "Halo {{nama}}, terima kasih atas pesanan pertama Anda di {{cabang}}. Sampai jumpa kembali.",
    },
  },
  points_expiring: {
    label: "Poin mau hangus",
    bodies: {
      santai: "Halo {{nama}}, {{poin_hangus}} poin Kakak di {{cabang}} akan hangus pada {{berlaku_sampai}}. Tukar sebelum hangus ya.",
      formal: "Halo {{nama}}, sebanyak {{poin_hangus}} poin Anda di {{cabang}} akan hangus pada {{berlaku_sampai}}. Silakan tukarkan sebelum tanggal tersebut.",
    },
  },
  tier_upgraded: {
    label: "Naik level",
    bodies: {
      santai: "Selamat, {{nama}}! Sekarang Kakak sudah level {{tier}} di {{cabang}}. Makasih sudah sering mampir.",
      formal: "Selamat, {{nama}}. Anda kini berada di level {{tier}} di {{cabang}}. Terima kasih atas kunjungan Anda.",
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
    })),
  ),
  ...(Object.entries(ACCOUNT_BODIES) as [AccountTrigger, (typeof ACCOUNT_BODIES)[AccountTrigger]][]).flatMap(([trigger, spec]) =>
    (Object.keys(spec.bodies) as AutomationStyle[]).map((style) => ({
      key: automationStyleKey(trigger, style),
      label: `Pesan otomatis ${spec.label.toLowerCase()} · ${STYLE_LABELS[style]}`,
      purpose: "transactional" as const,
      body: spec.bodies[style],
    })),
  ),
  ...(Object.keys(RECEIPT_BODIES) as AutomationStyle[]).map((style) => ({
    key: receiptStyleKey(style),
    label: `Struk WhatsApp · ${STYLE_LABELS[style]}`,
    purpose: "transactional" as const,
    body: RECEIPT_BODIES[style],
  })),
];

export function findStyle(key: string): MessageStyle | null {
  return MESSAGE_STYLES.find((s) => s.key === key) ?? null;
}

/**
 * The body as it is registered in Qontak: each variable becomes {{1}}, {{2}} and so on, in `order`
 * (the variable order the admin set) or else in order of first use.
 */
export function numberedBody(body: string, order: readonly string[] | null): string {
  const keys = order?.length ? order : templateVariables(body);
  return body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (match, key: string) => {
    const index = keys.indexOf(key);
    return index === -1 ? match : `{{${index + 1}}}`;
  });
}

/** The numbered parameters of a style's Qontak template, in order: {{1}} is the first variable used. */
export function styleVariables(style: MessageStyle): string[] {
  return templateVariables(style.body);
}

/**
 * The style's template row for this merchant, made the first time it is needed with the catalogue's
 * body. A row's body is never rewritten here: what is registered in Qontak is what was saved.
 */
export async function ensureStyleTemplate(db: CrmConn, merchantId: string, key: string): Promise<Template> {
  const style = findStyle(key);
  if (!style) throw new CrmError("Gaya pesan tidak dikenal.", "not_found");
  const input = { name: style.label, channel: "whatsapp" as const, purpose: style.purpose, subject: null, body: style.body, providerTemplateName: null };
  validateTemplate(input);
  await db
    .insertInto("crm_message_templates")
    .values({ merchant_id: merchantId, name: style.label.slice(0, 80), channel: "whatsapp", purpose: style.purpose, body: style.body, style_key: key })
    .onConflict((oc) => oc.columns(["merchant_id", "style_key"]).where("style_key", "is not", null).doNothing())
    .execute();
  const row = await db
    .selectFrom("crm_message_templates")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("style_key", "=", key)
    .executeTakeFirstOrThrow();
  return (await getTemplate(db, merchantId, row.id))!;
}

export interface StyleSetup {
  style: MessageStyle;
  templateId: string | null;
  /**
   * The body saved for this merchant, which is what was registered with Qontak; the catalogue's body
   * until the style is first used. A later catalogue change never rewrites a saved row (#438 review).
   */
  body: string;
  /** The Qontak template id the technical admin entered; null until then. */
  providerTemplateName: string | null;
  providerVariables: string[] | null;
}

/** Every style with what this merchant has set up for it, for the platform's WhatsApp set-up page. */
export async function listStyleSetup(db: CrmConn, merchantId: string): Promise<StyleSetup[]> {
  const rows = await db
    .selectFrom("crm_message_templates")
    .select(["id", "style_key", "body", "provider_template_name", "provider_variables"])
    .where("merchant_id", "=", merchantId)
    .where("style_key", "is not", null)
    .execute();
  const byKey = new Map(rows.map((r) => [r.style_key!, r]));
  return MESSAGE_STYLES.map((style) => {
    const row = byKey.get(style.key);
    return {
      style,
      templateId: row?.id ?? null,
      body: row?.body ?? style.body,
      providerTemplateName: row?.provider_template_name ?? null,
      providerVariables: row?.provider_variables ?? null,
    };
  });
}

/** Keys of the styles that can reach WhatsApp now: with a Qontak id, or any style when Qontak is not the sender. */
export async function readyStyleKeys(db: CrmConn, merchantId: string, needsProviderId: boolean): Promise<Set<string>> {
  if (!needsProviderId) return new Set(MESSAGE_STYLES.map((s) => s.key));
  const rows = await db
    .selectFrom("crm_message_templates")
    .select("style_key")
    .where("merchant_id", "=", merchantId)
    .where("style_key", "is not", null)
    .where(sql<boolean>`coalesce(trim(provider_template_name), '') <> ''`)
    .execute();
  return new Set(rows.map((r) => r.style_key!));
}

/** A WhatsApp template the merchant wrote themselves, for the set-up page next to the styles. */
export interface CustomWhatsAppTemplate {
  id: string;
  name: string;
  body: string;
  providerTemplateName: string | null;
  providerVariables: string[] | null;
}

export async function listCustomWhatsAppTemplates(db: CrmConn, merchantId: string): Promise<CustomWhatsAppTemplate[]> {
  const rows = await db
    .selectFrom("crm_message_templates")
    .select(["id", "name", "body", "provider_template_name", "provider_variables"])
    .where("merchant_id", "=", merchantId)
    .where("channel", "=", "whatsapp")
    .where("style_key", "is", null)
    .orderBy("name")
    .execute();
  return rows.map((r) => ({ id: r.id, name: r.name, body: r.body, providerTemplateName: r.provider_template_name, providerVariables: r.provider_variables }));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ProviderTarget = { styleKey: string } | { templateId: string };

export interface ProviderChange {
  templateId: string;
  before: { providerTemplateName: string | null; providerVariables: string[] | null };
  after: { providerTemplateName: string | null; providerVariables: string[] | null };
}

/**
 * The technical admin's half of a WhatsApp template (platform WhatsApp set-up, #400): the id of the
 * template approved in the merchant's Qontak account, and which variable fills {{1}}, {{2}} and so
 * on. Qontak ids are UUIDs; an empty id takes the template back off WhatsApp, so its messages wait.
 */
export async function setProviderTemplate(
  db: CrmConn,
  merchantId: string,
  target: ProviderTarget,
  providerTemplateName: string | null,
  providerVariables: string[] | null,
  options: { requireUuid: boolean },
): Promise<ProviderChange> {
  const name = providerTemplateName?.trim() || null;
  if (name && options.requireUuid && !UUID.test(name)) throw new CrmError("ID Qontak berbentuk UUID, salin dari pesan yang sudah disetujui di Qontak.");
  const template =
    "styleKey" in target ? await ensureStyleTemplate(db, merchantId, target.styleKey) : await getTemplate(db, merchantId, target.templateId);
  if (!template || template.channel !== "whatsapp") throw new CrmError("Isi pesan WhatsApp tidak ditemukan.", "not_found");
  const variables = providerVariables?.length ? providerVariables : null;
  validateTemplate({ ...template, providerTemplateName: name, providerVariables: variables });
  if (variables) {
    // Exactly the variables the body uses, each once (validateTemplate refuses a repeat): Qontak fills
    // {{1}}…{{n}} in this order, so a missing one leaves a gap and an extra one shifts every value after it (#438 review).
    const used = new Set(templateVariables(template.body));
    const missing = [...used].filter((key) => !variables.includes(key));
    if (missing.length) throw new CrmError(`Urutan variabel belum memuat ${missing.map((k) => `{{${k}}}`).join(", ")} yang dipakai di isi pesan.`);
    const extra = [...new Set(variables.filter((key) => !used.has(key)))];
    if (extra.length) throw new CrmError(`Urutan variabel memuat ${extra.map((k) => `{{${k}}}`).join(", ")} yang tidak dipakai di isi pesan.`);
  }
  const before = { providerTemplateName: template.providerTemplateName, providerVariables: template.providerVariables };
  await db
    .updateTable("crm_message_templates")
    .set({ provider_template_name: name, provider_variables: variables, updated_at: new Date() })
    .where("merchant_id", "=", merchantId)
    .where("id", "=", template.id)
    .execute();
  return { templateId: template.id, before, after: { providerTemplateName: name, providerVariables: variables } };
}
