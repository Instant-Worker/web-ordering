"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/action-state";
import type { StudioAction } from "@/lib/telemetry/events";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { addStaffContact, removeStaffContact, saveWaOrderSettings, WaOrderError } from "@/server/order/wa/settings";
import { trackStaffAction, trackStaffActionRejected } from "@/server/telemetry/staff";
import { cancelOwnNumber, requestOwnNumber, WaNumberError } from "@/server/whatsapp/merchant-number";
import { ownSessionView, startOwnSession, type QrView } from "@/server/whatsapp/merchant-session";
import { OpenWaSessionProvider, openWaSessionsConfig } from "@/server/whatsapp/openwa-sessions";
import { requireWaOrderWrite } from "./access";

type Context = Awaited<ReturnType<typeof requireWaOrderWrite>>;

async function run(action: StudioAction, slug: string, change: (context: Context) => Promise<unknown>): Promise<ActionState> {
  const context = await requireWaOrderWrite(slug);
  try {
    await change(context);
  } catch (error) {
    if (error instanceof WaOrderError || error instanceof WaNumberError) {
      trackStaffActionRejected(action, context, error.kind);
      return { error: error.message, ...(error.field ? { field: error.field } : {}) };
    }
    throw error;
  }
  trackStaffAction("studio", action, context);
  revalidatePath(`/admin/m/${slug}/kak-servi`);
  return { saved: Date.now() };
}

export async function saveWaOrderSettingsAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("wa_order_saved", slug, ({ access }) =>
    saveWaOrderSettings(getDb(), access.merchantId, {
      enabled: formData.get("enabled") === "on",
      aiEnabled: formData.get("aiEnabled") === "on",
      tone: formData.get("tone"),
      codePrefix: formData.get("codePrefix"),
    }),
  );
}

export async function addWaStaffAction(slug: string, storeId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  if (!isUuid(storeId)) return { error: "Cabang tidak ditemukan." };
  return run("wa_order_staff_added", slug, ({ access }) => addStaffContact(getDb(), access.merchantId, storeId, formData.get("phone")));
}

export async function removeWaStaffAction(slug: string, storeId: string, phone: string): Promise<ActionState> {
  if (!isUuid(storeId)) return { error: "Cabang tidak ditemukan." };
  return run("wa_order_staff_removed", slug, ({ access }) => removeStaffContact(getDb(), access.merchantId, storeId, phone));
}

export async function requestWaNumberAction(slug: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run("wa_number_requested", slug, ({ access }) => requestOwnNumber(getDb(), access.merchantId, formData.get("phone")));
}

/** The OpenWA sessions API, or null when OpenWA is not set up on this deployment. */
function sessionProvider(): OpenWaSessionProvider | null {
  const config = openWaSessionsConfig(process.env);
  return config ? new OpenWaSessionProvider(config) : null;
}

export async function cancelWaNumberAction(slug: string): Promise<ActionState> {
  return run("wa_number_cancelled", slug, ({ access }) => cancelOwnNumber(getDb(), access.merchantId, new Date(), sessionProvider() ?? undefined));
}

export async function startWaSessionAction(slug: string): Promise<ActionState> {
  return run("wa_number_qr_started", slug, ({ access }) => {
    const provider = sessionProvider();
    if (!provider) throw new WaNumberError("Nomor sendiri belum bisa disambungkan di sini. Hubungi tim Servana.");
    return startOwnSession(getDb(), access.merchantId, provider);
  });
}

/** What the QR panel asks every few seconds: the status refreshed from the session, and the picture while a scan is due. */
export async function pollWaNumberAction(slug: string): Promise<QrView | null> {
  const { access } = await requireWaOrderWrite(slug);
  const provider = sessionProvider();
  return provider ? ownSessionView(getDb(), access.merchantId, provider) : null;
}
