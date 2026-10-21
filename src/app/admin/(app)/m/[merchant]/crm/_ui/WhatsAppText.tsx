import { whatsAppRuns, whatsAppSegments } from "@/lib/crm/whatsapp-text";

/** A WhatsApp text with *x* shown bold, as WhatsApp shows it (previews of #539 and #555). */
export function WhatsAppText({ text }: { text: string }) {
  return (
    <>
      {whatsAppRuns(text).map((run, i) => (run.bold ? <strong key={i}>{run.text}</strong> : run.text))}
    </>
  );
}

/**
 * A filled preview, with what a variable filled marked. Bold is found across the pieces, so
 * `*{{kode_voucher}}*` shows the code bold, never starred (#599 S4). Every filled preview of a WhatsApp
 * message renders through this one component (Hermes on #600: the sheet still showed `*••••••*`).
 */
export function WhatsAppFilled({ parts }: { parts: readonly { text: string; filled: boolean }[] }) {
  return (
    <>
      {whatsAppSegments(parts).map((p, i) => {
        const text = p.bold ? <strong>{p.text}</strong> : p.text;
        return p.filled ? <mark key={i}>{text}</mark> : <span key={i}>{text}</span>;
      })}
    </>
  );
}
