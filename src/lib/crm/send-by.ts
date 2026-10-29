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
