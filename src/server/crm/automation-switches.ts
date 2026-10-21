import { sql } from "kysely";
import { inTransaction, type CrmConn } from "./db";
import { CrmError } from "./errors";
import { AUTOMATION_TRIGGERS, saveAutomation, type AutomationTrigger } from "./messaging";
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
  /** The channel of that text, which is the sender it waits for (`fire()` gates per channel). */
  channel: string;
}

/** The five switches with their state for this merchant; three in stamp mode. */
export async function listAutomationSwitches(db: CrmConn, merchantId: string): Promise<AutomationSwitch[]> {
  const rows = await db
    .selectFrom("crm_automations as a")
    .innerJoin("crm_message_templates as t", "t.id", "a.template_id")
    .select(["a.trigger", "a.name", "a.is_active", "t.body", "t.channel", "t.subject", "t.style_key", "t.body_edited_at", "t.provider_template_name"])
    .where("a.merchant_id", "=", merchantId)
    .orderBy("a.created_at")
    .execute();
  const program = await db.selectFrom("crm_programs").select("mode").where("merchant_id", "=", merchantId).executeTakeFirst();
  // A stamp card has no points to expire and no levels (ADR-075): those two switches are left out,
  // unless one is on, so the owner can still switch it off (#579 item 2).
  const shownSpecs = AUTOMATION_SWITCHES.filter(
    (spec) => program?.mode !== "stamps" || !POINTS_ONLY_TRIGGERS.has(spec.trigger) || rows.some((r) => r.trigger === spec.trigger && r.is_active),
  );
  return shownSpecs.map((spec) => {
    const own = rows.filter((r) => r.trigger === spec.trigger);
    const shown = own.find((r) => r.is_active) ?? own[0];
    return {
      trigger: spec.trigger,
      name: shown?.name ?? spec.name,
      when: AUTOMATION_TRIGGERS.find((t) => t.key === spec.trigger)!.description,
      on: own.some((r) => r.is_active),
      // The words the guest gets: a style row nobody edited reads the current default (#539).
      body: shown ? effectiveStyleText(shown).body : findStyle(automationStyleKey(spec.trigger, "santai"))!.body,
      // A new switch is made in the Santai style, which goes out on WhatsApp.
      channel: shown?.channel ?? "whatsapp",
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
    const template = await ensureStyleTemplate(trx, merchantId, automationStyleKey(spec.trigger, "santai"));
    await saveAutomation(trx, merchantId, null, {
      name: spec.name,
      trigger: spec.trigger,
      days: spec.days,
      templateId: template.id,
      voucherProgramId: null,
      cooldownDays: spec.cooldownDays,
      isActive: true,
    });
  });
}
