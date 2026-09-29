/*
 * Feature flags Servana reads from PostHog (docs/TELEMETRY.md). Each flag has a default that applies
 * when PostHog is not configured, cannot be reached, or has no such flag, so a PostHog outage never
 * changes what merchants and guests see. Flags are evaluated per staff user with the merchant and
 * store as PostHog groups, so a flag can target one merchant.
 */

export const FEATURE_FLAGS = {
  /**
   * AI helpers in Studio (menu import, dish descriptions, customization suggestions). Off hides them
   * and refuses the calls, for when the AI provider misbehaves or costs need capping for a merchant.
   * Still needs ANTHROPIC_API_KEY.
   */
  "studio-ai-assist": { default: true },
  /**
   * CRM background work (the minute tick: order relay, expiry, campaigns, message delivery).
   * Off pauses it for every merchant; queued work resumes when it is back on.
   */
  "crm-background-jobs": { default: true },
  /**
   * The online payment expiry sweep (the minute tick for ADR-034). Off pauses it for every merchant;
   * pending payments past their time are swept when it is back on.
   */
  "payments-background-jobs": { default: true },
  /**
   * POS background work (the minute tick: order pushes and menu pushes, ADR-036). Off pauses it for
   * every merchant; queued pushes wait and resume when it is back on. Payment is never affected.
   */
  "pos-background-jobs": { default: true },
} as const satisfies Record<string, { default: boolean }>;

export type FeatureFlag = keyof typeof FEATURE_FLAGS;

export function flagDefault(flag: FeatureFlag): boolean {
  return FEATURE_FLAGS[flag].default;
}

/** PostHog answers a boolean, a variant name (on), or undefined (unknown: keep the default). */
export function resolveFlag(flag: FeatureFlag, value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value !== "false" && value !== "off";
  return flagDefault(flag);
}
