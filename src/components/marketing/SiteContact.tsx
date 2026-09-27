"use client";

import { createContext, useContext, useEffect } from "react";
import { usePathname } from "next/navigation";
import type { SiteCtaPlacement } from "@/lib/telemetry/events";
import { setTelemetryContext, track } from "@/lib/telemetry/browser";
import { whatsappLink, type SalesContact } from "@/lib/marketing/demo-request";
import type { SiteLocale } from "@/lib/marketing/routes";

const ContactContext = createContext<SalesContact>({ whatsapp: null, email: null });

/** Hands the sales contact to every WhatsApp button and form on the page, and tags analytics as the public site. */
export function SiteContactProvider({ contact, children }: { contact: SalesContact; children: React.ReactNode }) {
  useEffect(() => {
    setTelemetryContext({ service: "site" });
  }, []);
  return <ContactContext.Provider value={contact}>{children}</ContactContext.Provider>;
}

export function useSalesContact() {
  return useContext(ContactContext);
}

/** WhatsApp's speech-bubble mark, drawn here so the button is recognisable at a glance. */
export function WhatsAppGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="wa-glyph">
      <path
        fill="currentColor"
        d="M12.04 2a9.9 9.9 0 0 0-8.5 14.98L2 22l5.16-1.5A9.9 9.9 0 1 0 12.04 2Zm0 18.1a8.2 8.2 0 0 1-4.2-1.15l-.3-.18-3.06.89.9-2.98-.2-.31a8.2 8.2 0 1 1 6.86 3.73Zm4.5-6.14c-.25-.12-1.46-.72-1.69-.8-.23-.08-.39-.12-.55.12-.16.25-.63.8-.78.96-.14.16-.29.18-.53.06a6.7 6.7 0 0 1-3.34-2.92c-.25-.43.25-.4.72-1.34.08-.16.04-.3-.02-.42-.06-.12-.55-1.33-.76-1.82-.2-.48-.4-.41-.55-.42h-.47a.9.9 0 0 0-.65.3 2.74 2.74 0 0 0-.86 2.04 4.77 4.77 0 0 0 1 2.53 10.9 10.9 0 0 0 4.18 3.69c1.55.67 2.16.73 2.94.61.47-.07 1.46-.6 1.66-1.17.2-.58.2-1.07.14-1.17-.06-.1-.22-.16-.47-.28Z"
      />
    </svg>
  );
}

interface WhatsAppButtonProps {
  locale: SiteLocale;
  placement: SiteCtaPlacement;
  /** The message that is already typed when WhatsApp opens. */
  message: string;
  label: string;
  /** Read out after the label, so screen-reader users know WhatsApp will open. */
  hint: string;
  className?: string;
}

/** A link that opens a WhatsApp chat with Servana's sales team, message already written. */
export function WhatsAppButton({ locale, placement, message, label, hint, className = "site-button site-button--whatsapp" }: WhatsAppButtonProps) {
  const contact = useSalesContact();
  const pathname = usePathname();
  if (!contact.whatsapp) return null;
  return (
    <a
      href={whatsappLink(contact.whatsapp, message)}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      data-placement={placement}
      onClick={() => track("site.whatsapp_clicked", { placement, locale, page: pathname })}
    >
      <WhatsAppGlyph />
      <span>{label}</span>
      <span className="site-sr-only"> {hint}</span>
    </a>
  );
}
