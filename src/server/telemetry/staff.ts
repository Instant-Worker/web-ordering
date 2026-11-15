import type { MerchantContext } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { killSwitchOn } from "@/server/platform/settings";
import type { CrmAction, StudioAction } from "@/lib/telemetry/events";
import { isFlagEnabled, trackServer, type Actor } from "./posthog";

/*
 * Studio and CRM form actions all run through a small `run` helper per page (menu, stores, CRM…).
 * These record what happened to each one: saved, refused for lack of permission, or rejected for bad
 * input, keyed by the staff user's id with the merchant as a PostHog group.
 */

type Service = "studio" | "crm";
type Action<S extends Service> = S extends "studio" ? StudioAction : CrmAction;

export function staffActor(context: MerchantContext): Actor {
  return { distinctId: context.user.userId, merchantId: context.access.merchantId };
}

function base(context: MerchantContext) {
  return { merchant_id: context.access.merchantId, role: context.access.roleName };
}

export function trackStaffAction<S extends Service>(service: S, action: Action<S>, context: MerchantContext): void {
  const event = `${service}.${action}` as `studio.${StudioAction}` | `crm.${CrmAction}`;
  trackServer(event, base(context), staffActor(context));
}

export function trackStaffActionDenied<S extends Service>(action: Action<S>, context: MerchantContext): void {
  trackServer("studio.action_denied", { ...base(context), action }, staffActor(context));
}

/**
 * Why a change was refused: the form's input was invalid, a business rule said no (a dish still in
 * use, a duplicate code), or file storage failed. Never the message itself, which can quote input.
 */
export type RejectReason = "input" | "rule" | "storage";

export function trackStaffActionRejected<S extends Service>(action: Action<S>, context: MerchantContext, reason: RejectReason): void {
  trackServer("studio.action_rejected", { ...base(context), action, reason }, staffActor(context));
}

/** The `studio-ai-assist` flag for this staff user and merchant (src/lib/telemetry/flags.ts). */
export async function aiAssistEnabled(context: MerchantContext): Promise<boolean> {
  return (await killSwitchOn(getDb(), "kill_studio_ai")) && (await isFlagEnabled("studio-ai-assist", staffActor(context)));
}

export type AiFeature = "describe_dish" | "suggest_customizations" | "extract_menu" | "draft_message" | "pick_promo";

/** One AI call: whether it produced something usable, and if not, why (a short code, never the text). */
export function trackAiUse(context: MerchantContext, feature: AiFeature, outcome: { ok: true; dishCount?: number; fileCount?: number } | { ok: false; reason: "provider" | "unreadable" | "empty" }): void {
  trackServer(
    "studio.ai_used",
    {
      merchant_id: context.access.merchantId,
      feature,
      ok: outcome.ok,
      ...(outcome.ok ? { dish_count: outcome.dishCount, file_count: outcome.fileCount } : { reason: outcome.reason }),
    },
    staffActor(context),
  );
}
