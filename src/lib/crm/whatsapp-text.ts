/** A run of a WhatsApp text: WhatsApp shows *x* (on one line) as bold. */
export type WhatsAppRun = { text: string; bold: boolean };

/** Splits a WhatsApp text into plain and bold runs, the way WhatsApp renders it. Pure and client-safe. */
export function whatsAppRuns(text: string): WhatsAppRun[] {
  return text
    .split(/\*([^*\n]+)\*/g)
    .map((part, i) => ({ text: part, bold: i % 2 === 1 }))
    .filter((run) => run.text !== "");
}
