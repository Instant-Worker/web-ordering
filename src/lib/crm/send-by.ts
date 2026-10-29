export type AutomationTrigger = "first_order" | "birthday" | "inactive" | "points_expiring" | "tier_upgraded";

/**
 * How one automatic message reaches a customer (#540, ADR-084): WhatsApp only, email only, or WhatsApp
 * first with email only when WhatsApp cannot reach the customer or fails. One message per occasion.
 */
export type AutomationSendBy = "whatsapp" | "email" | "whatsapp_then_email";

export const AUTOMATION_SEND_BY: readonly AutomationSendBy[] = ["whatsapp", "email", "whatsapp_then_email"];

/** The channels an automation may send on, which are the senders it waits for. */
export function sendByChannels(sendBy: AutomationSendBy): ("whatsapp" | "email")[] {
  return sendBy === "whatsapp_then_email" ? ["whatsapp", "email"] : [sendBy];
}

/**
 * The automatic messages that are not promos and are tied to earning: thanks for a first order, points
 * about to expire, a new level. WhatsApp needs no promo consent for them, only a number the guest proved
 * (`EARNING_TRIGGERS`); email still needs the email consent (ADR-084). Birthday and win-back are promos.
 */
export const ACCOUNT_TRIGGERS: ReadonlySet<AutomationTrigger> = new Set(["first_order", "tier_upgraded", "points_expiring"]);
