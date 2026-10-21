import { whatsAppRuns } from "@/lib/crm/whatsapp-text";

/** A WhatsApp text with *x* shown bold, as WhatsApp shows it (previews of #539 and #555). */
export function WhatsAppText({ text }: { text: string }) {
  return (
    <>
      {whatsAppRuns(text).map((run, i) => (run.bold ? <strong key={i}>{run.text}</strong> : run.text))}
    </>
  );
}
