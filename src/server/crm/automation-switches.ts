import { sql } from "kysely";
import { inTransaction, type CrmConn } from "./db";
import { CrmError } from "./errors";
import { AUTOMATION_SEND_BY, type AutomationSendBy } from "@/lib/crm/send-by";
import { AUTOMATION_TRIGGERS, defaultSendBy, saveAutomation, type AutomationTrigger } from "./messaging";
import { automationStyleKey, effectiveStyleText, ensureStyleTemplate, findStyle } from "./styles";
import { POINTS_REMINDER_DAYS } from "./suggestions";

/**
 * "Pesan otomatis" as five switches on Kirim pesan (#544 point 4, #549; spec §6): one per kind, ready
 * to switch on in the approved Santai style, whether or not WhatsApp is connected yet. A merchant's
 * own automation of that kind is switched as it was set; otherwise one is made with these numbers.
 * The first three match the starter pack (`STARTER_PRESETS`), so either way the owner gets the same.
 */
export interface AutomationSwitchSpec {
  trigger: AutomationTrigger;
  name: string;
  days: number;
  cooldownDays: number;
}

export const AUTOMATION_SWITCHES: readonly AutomationSwitchSpec[] = [
  { trigger: "first_order", name: "Terima kasih setelah pesanan pertama", days: 0, cooldownDays: 0 },
  { trigger: "birthday", name: "Ucapan ulang tahun", days: 0, cooldownDays: 300 },
  { trigger: "inactive", name: "Lama tidak datang 30 hari", days: 30, cooldownDays: 60 },
  { trigger: "points_expiring", name: "Poin mau hangus", days: POINTS_REMINDER_DAYS, cooldownDays: 30 },
  { trigger: "tier_upgraded", name: "Naik level", days: 0, cooldownDays: 0 },
];

/** Automatic messages about points and levels, which a stamp programme does not have. */
export const POINTS_ONLY_TRIGGERS: ReadonlySet<AutomationTrigger> = new Set(["points_expiring", "tier_upgraded"]);

export interface AutomationSwitch {
  trigger: AutomationTrigger;
  name: string;
  /** When it is sent, in a few words. */
  when: string;
  on: boolean;
  /** The text that goes out: the merchant's own when they have one, else the Santai style. */
  body: string;
  /**
   * The same message by email (#540): the style's email text, the merchant's own when they edited it,
   * so Studio shows what an email guest gets. Null when the text exists on WhatsApp only.
   */
  email: { subject: string | null; body: string } | null;
  /** How it reaches a customer (#540): the merchant's choice, else the default a new one would get. */
  sendBy: AutomationSendBy;
  /**
   * Whether its text exists on both channels: a style's text does; a text of the owner's own exists on
   * its one channel, so the channel cannot be changed (`setAutomationSendBy`).
   */
  canChooseChannel: boolean;
}

/** The five switches with their state for this merchant; three in stamp mode. */
export async function listAutomationSwitches(db: CrmConn, merchantId: string): Promise<AutomationSwitch[]> {
  const rows = await db
    .selectFrom("crm_automations as a")
    .innerJoin("crm_message_templates as t", "t.id", "a.template_id")
    .select(["a.trigger", "a.name", "a.is_active", "a.send_by", "t.body", "t.channel", "t.subject", "t.style_key", "t.body_edited_at", "t.provider_template_name"])
    .where("a.merchant_id", "=", merchantId)
    .orderBy("a.created_at")
    .execute();
  const program = await db.selectFrom("crm_programs").select("mode").where("merchant_id", "=", merchantId).executeTakeFirst();
  const fresh = await defaultSendBy(db, merchantId);
  // The style's email rows, for the email text of each switch (#540).
  const emailRows = await db
    .selectFrom("crm_message_templates")
    .select(["style_key", "channel", "subject", "body", "body_edited_at", "provider_template_name"])
    .where("merchant_id", "=", merchantId)
    .where("channel", "=", "email")
    .where("style_key", "is not", null)
    .execute();
  // A stamp card has no points to expire and no levels (ADR-075): those two switches are left out,
  // unless one is on, so the owner can still switch it off (#579 item 2).
  const shownSpecs = AUTOMATION_SWITCHES.filter(
    (spec) => program?.mode !== "stamps" || !POINTS_ONLY_TRIGGERS.has(spec.trigger) || rows.some((r) => r.trigger === spec.trigger && r.is_active),
  );
  return shownSpecs.map((spec) => {
    const own = rows.filter((r) => r.trigger === spec.trigger);
    const shown = own.find((r) => r.is_active) ?? own[0];
    const styleKey = shown ? shown.style_key : automationStyleKey(spec.trigger, "santai");
    const emailRow = shown?.channel === "email" ? shown : emailRows.find((r) => r.style_key === styleKey);
    const style = styleKey ? findStyle(styleKey) : null;
    return {
      trigger: spec.trigger,
      name: shown?.name ?? spec.name,
      when: AUTOMATION_TRIGGERS.find((t) => t.key === spec.trigger)!.description,
      on: own.some((r) => r.is_active),
      // The words the guest gets: a style row nobody edited reads the current default (#539).
      body: shown ? effectiveStyleText(shown).body : findStyle(automationStyleKey(spec.trigger, "santai"))!.body,
      email: emailRow ? effectiveStyleText(emailRow) : style ? { subject: style.subject, body: style.body } : null,
      // A new switch is made in the Santai style with the merchant's default channel.
      sendBy: (shown?.send_by as AutomationSendBy | undefined) ?? fresh,
      canChooseChannel: own.every((r) => r.style_key !== null),
    };
  });
}

/**
 * One tap on a switch. On: the merchant's first automation of this kind is switched on, or one is made
 * in the Santai style. Off: every automation of this kind is switched off. A double tap changes nothing.
 */
export async function switchAutomation(db: CrmConn, merchantId: string, trigger: string, on: boolean): Promise<void> {
  const spec = AUTOMATION_SWITCHES.find((s) => s.trigger === trigger);
  if (!spec) throw new CrmError("Pesan otomatis tidak dikenal.");
  await inTransaction(db, async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:automation:${merchantId}:${trigger}`}, 0))`.execute(trx);
    if (!on) {
      await trx.updateTable("crm_automations").set({ is_active: false }).where("merchant_id", "=", merchantId).where("trigger", "=", spec.trigger).execute();
      return;
    }
    const own = await trx
      .selectFrom("crm_automations")
      .select(["id", "is_active"])
      .where("merchant_id", "=", merchantId)
      .where("trigger", "=", spec.trigger)
      .orderBy("created_at")
      .execute();
    if (own.some((r) => r.is_active)) return;
    if (own.length) {
      await trx.updateTable("crm_automations").set({ is_active: true }).where("merchant_id", "=", merchantId).where("id", "=", own[0].id).execute();
      return;
    }
    await createSwitch(trx, merchantId, spec, true);
  });
}

/** Makes the switch's automation in the Santai style, with the merchant's default channel unless one is given. */
async function createSwitch(trx: CrmConn, merchantId: string, spec: AutomationSwitchSpec, isActive: boolean, sendBy?: AutomationSendBy) {
  const template = await ensureStyleTemplate(trx, merchantId, automationStyleKey(spec.trigger, "santai"));
  await saveAutomation(trx, merchantId, null, {
    name: spec.name,
    trigger: spec.trigger,
    days: spec.days,
    templateId: template.id,
    voucherProgramId: null,
    cooldownDays: spec.cooldownDays,
    isActive,
    sendBy,
  });
}

/**
 * One tap on "Kirim lewat" (#540): every automation of this kind goes by the chosen channel. A switch
 * not made yet is made switched off, so the choice is kept for when the owner switches it on. A text of
 * the owner's own exists on one channel only and is refused another.
 */
export async function setAutomationSendBy(db: CrmConn, merchantId: string, trigger: string, sendBy: string): Promise<void> {
  const spec = AUTOMATION_SWITCHES.find((s) => s.trigger === trigger);
  if (!spec) throw new CrmError("Pesan otomatis tidak dikenal.");
  const choice = AUTOMATION_SEND_BY.find((s) => s === sendBy);
  if (!choice) throw new CrmError("Pilihan kanal tidak dikenal.");
  await inTransaction(db, async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:automation:${merchantId}:${trigger}`}, 0))`.execute(trx);
    const own = await trx
      .selectFrom("crm_automations as a")
      .innerJoin("crm_message_templates as t", "t.id", "a.template_id")
      .select(["a.id", "t.style_key", "t.channel"])
      .where("a.merchant_id", "=", merchantId)
      .where("a.trigger", "=", spec.trigger)
      .execute();
    if (!own.length) return createSwitch(trx, merchantId, spec, false, choice);
    if (own.some((r) => r.style_key === null && r.channel !== choice)) {
      throw new CrmError("Isi pesan ini buatan sendiri dan hanya ada untuk satu kanal, jadi kanalnya tidak bisa diganti.");
    }
    await trx.updateTable("crm_automations").set({ send_by: choice }).where("merchant_id", "=", merchantId).where("trigger", "=", spec.trigger).execute();
  });
}
