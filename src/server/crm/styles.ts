import type { CrmConn } from "./db";
import { CrmError } from "./errors";
import { getTemplate, validateTemplate, type AutomationTrigger, type MessagePurpose, type SenderMode, type Template } from "./messaging";

/**
 * Message styles (#400, ADR-069). The owner does not write a promo; they pick a style, and the name,
 * sender, reward and dates fill the blanks. WhatsApp goes through OpenWA (ADR-073), which sends the
 * rendered text as it is, so every style can be sent once WhatsApp is connected. Copy reviewed by the
 * PM CRM in the PR that added it (#400, answer 3; review on #438). Santai says "Kakak", Singkat uses
 * no pronoun, Formal says "Anda".
 *
 * Variables: {{nama}} first name, {{cabang}} sender name (store, merchant or brand; ADR-069),
 * {{hadiah}} one sentence about the reward or an invitation without one (always after a full stop or
 * an exclamation mark, since it starts with a capital), {{poin_hangus}},
 * {{berlaku_sampai}} and {{tier}} for the account messages. Every body starts and ends with words.
 */

export type PromoKind = "lapsed" | "loyal" | "birthday" | "everyone";
export type PromoStyle = "santai" | "singkat" | "formal";
export type AutomationStyle = "santai" | "formal";

export interface MessageStyle {
  key: string;
  /** What the owner sees on the style chip. */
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
 * automations use the promo styles of the same kind.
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

export const promoStyleKey = (kind: PromoKind, style: PromoStyle) => `promo.${kind}.${style}`;

/** The style an automation sends in. Santai and formal only; birthday and lapsed share the promo styles. */
export function automationStyleKey(trigger: AutomationTrigger, style: AutomationStyle): string {
  if (trigger === "birthday") return promoStyleKey("birthday", style);
  if (trigger === "inactive") return promoStyleKey("lapsed", style);
  return `auto.${trigger}.${style}`;
}

/** Every style, promo kinds first. */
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
];

export function findStyle(key: string): MessageStyle | null {
  return MESSAGE_STYLES.find((s) => s.key === key) ?? null;
}

/**
 * The style's template row for this merchant, made the first time it is needed with the catalogue's
 * body. A row's body is never rewritten here, so a later catalogue change leaves saved rows as they are.
 */
export async function ensureStyleTemplate(db: CrmConn, merchantId: string, key: string): Promise<Template> {
  const style = findStyle(key);
  if (!style) throw new CrmError("Gaya pesan tidak dikenal.", "not_found");
  const input = { name: style.label, channel: "whatsapp" as const, purpose: style.purpose, subject: null, body: style.body };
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

/** Keys of the styles that can reach WhatsApp now: every style while WhatsApp can send, none while it is off. */
export function readyStyleKeys(whatsApp: SenderMode): Set<string> {
  return whatsApp === "off" ? new Set() : new Set(MESSAGE_STYLES.map((s) => s.key));
}
