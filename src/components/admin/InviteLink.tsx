"use client";

import { startTransition, useActionState, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, Copy, MessageCircle } from "lucide-react";
import { ServingSpinner } from "@/components/motion/ServingLoader";

export interface InviteLinkState {
  error?: string;
  saved?: number;
  link?: { path: string; email: string; expiresAt: string };
}

type Action = (state: InviteLinkState, formData: FormData) => Promise<InviteLinkState>;

interface InviteLinkFormProps {
  action: Action;
  children: ReactNode;
  submitLabel: string;
  merchantName: string;
  className?: string;
  resetOnSave?: boolean;
  variant?: "primary" | "quiet";
  "aria-label"?: string;
}

function formatUntil(iso: string): string {
  return new Intl.DateTimeFormat("id-ID", {
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Jakarta",
  }).format(new Date(iso));
}

/**
 * A form whose server action makes an invite link. The link is shown once, right here, with copy and
 * WhatsApp buttons: the platform does not send email (ADR-024), the owner shares the link themselves.
 */
export function InviteLinkForm({
  action,
  children,
  submitLabel,
  merchantName,
  className,
  resetOnSave,
  variant = "primary",
  ...rest
}: InviteLinkFormProps) {
  const [state, formAction, pending] = useActionState(action, {});
  const formRef = useRef<HTMLFormElement>(null);
  const messageId = useId();

  useEffect(() => {
    if (resetOnSave && state.saved) formRef.current?.reset();
  }, [resetOnSave, state.saved]);

  return (
    <div className={className}>
      <form
        ref={formRef}
        aria-label={rest["aria-label"]}
        aria-busy={pending}
        aria-describedby={state.error ? messageId : undefined}
        className="admin-form studio-invite-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          const formData = new FormData(event.currentTarget);
          startTransition(() => formAction(formData));
        }}
      >
        {children}
        <div className="studio-form-actions">
          <button type="submit" className={`admin-button${variant === "quiet" ? " admin-button-quiet" : ""}`} disabled={pending}>
            {pending ? <><ServingSpinner />Membuat link…</> : submitLabel}
          </button>
        </div>
        <p id={messageId} className={state.error ? "admin-error" : "admin-saved"} role="status" aria-live="polite">
          {state.error ?? ""}
        </p>
      </form>
      {state.link && <LinkPanel key={state.saved} link={state.link} merchantName={merchantName} />}
    </div>
  );
}

/** The link only exists after the action ran in the browser, so the origin is read at render. */
function LinkPanel({ link, merchantName }: { link: NonNullable<InviteLinkState["link"]>; merchantName: string }) {
  const [copied, setCopied] = useState(false);
  const url = `${window.location.origin}${link.path}`;
  const message = `Halo, Anda diundang menjadi staf ${merchantName} di Servana. Buka link ini untuk membuat akun: ${url}`;
  return (
    <div className="studio-invite-link" role="region" aria-label={`Link undangan untuk ${link.email}`}>
      <p>
        Link untuk <strong>{link.email}</strong>. Kirim sendiri lewat WhatsApp atau chat. Link hanya tampil sekali dan berlaku sampai{" "}
        {formatUntil(link.expiresAt)}.
      </p>
      <div className="studio-invite-url">
        <input readOnly value={url} aria-label="Link undangan" onFocus={(event) => event.currentTarget.select()} />
        <button
          type="button"
          className="admin-button admin-button-quiet"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />} {copied ? "Tersalin" : "Salin"}
        </button>
        <a className="admin-button" href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">
          <MessageCircle size={16} aria-hidden="true" /> WhatsApp
        </a>
      </div>
    </div>
  );
}
