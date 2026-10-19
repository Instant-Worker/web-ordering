import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb } from "@/server/crm/db";
import { CrmError } from "@/server/crm/errors";
import { parseProviderVariables, whatsAppProvider } from "@/server/crm/messaging";
import { findStyle, setProviderTemplate, type ProviderTarget } from "@/server/crm/styles";
import { isUuid } from "@/server/menu/validation";
import { platformAudit } from "./audit";
import { PlatformError } from "./merchants";

export interface WhatsAppTemplateForm {
  /** A message style's key, or empty for one of the merchant's own templates. */
  styleKey: string;
  templateId: string;
  providerTemplateName: string;
  providerVariables: string;
}

/**
 * The platform's WhatsApp set-up (#400, ADR-069): a technical admin enters the Qontak template id and
 * variable order the owner never sees. Called only after `requirePlatformAdmin`; recorded in the
 * platform audit log with the values before and after.
 */
export async function setWhatsAppTemplate(db: Kysely<DB>, adminId: string, merchantId: string, form: WhatsAppTemplateForm, now = new Date()): Promise<void> {
  if (!isUuid(merchantId)) throw new PlatformError("Merchant tidak ditemukan.");
  let target: ProviderTarget;
  if (form.styleKey) {
    if (!findStyle(form.styleKey)) throw new PlatformError("Gaya pesan tidak dikenal.");
    target = { styleKey: form.styleKey };
  } else if (isUuid(form.templateId)) {
    target = { templateId: form.templateId };
  } else {
    throw new PlatformError("Isi pesan WhatsApp tidak ditemukan.");
  }
  await db.transaction().execute(async (trx) => {
    const merchant = await trx.selectFrom("merchants").select("id").where("id", "=", merchantId).where("deleted_at", "is", null).executeTakeFirst();
    if (!merchant) throw new PlatformError("Merchant tidak ditemukan.");
    let change;
    try {
      change = await setProviderTemplate(crmDb(trx), merchantId, target, form.providerTemplateName, parseProviderVariables(form.providerVariables), {
        requireUuid: whatsAppProvider() === "qontak",
      });
    } catch (error) {
      if (error instanceof CrmError) throw new PlatformError(error.message);
      throw error;
    }
    await platformAudit(
      trx,
      adminId,
      { action: "whatsapp_template_set", merchantId, detail: { styleKey: form.styleKey || null, templateId: change.templateId, from: change.before, to: change.after } },
      now,
    );
  });
}
