"use client";

import { startTransition, useActionState, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, Copy, MessageCircle } from "lucide-react";
import { ServingSpinner } from "@/components/motion/ServingLoader";

export interface InviteLinkState {
  error?: string;
  saved?: number;
  link?: { path: string; email: string; expiresAt: string };
  /** What happened to the email with the link (#630c); absent for links that are never emailed. */
  emailed?: "sent" | "failed" | "off";
  /** A page to go to next, such as the merchant a platform admin just added. */
  next?: { href: string; label: string };
}

/** What the link is for, which decides the message sent with it. */
export type LinkKind = "staff" | "owner" | "platform_admin" | "password_reset";

function shareMessage(kind: LinkKind, merchantName: string, url: string): string {
  switch (kind) {
    case "owner":
      return `Halo, akun Servana untuk ${merchantName} sudah siap. Buka link ini untuk membuat akun pemilik: ${url}`;
    case "platform_admin":
      return `Halo, Anda diundang menjadi admin platform Servana. Buka link ini untuk bergabung: ${url}`;
    case "password_reset":
      return `Halo, ini link untuk membuat password baru akun Servana Anda. Link hanya bisa dipakai sekali: ${url}`;
    default:
      return `Halo, Anda diundang menjadi staf ${merchantName} di Servana. Buka link ini untuk membuat akun: ${url}`;
  }
}

type Action = (state: InviteLinkState, formData: FormData) => Promise<InviteLinkState>;

interface InviteLinkFormProps {
  action: Action;
  children: ReactNode;
  submitLabel: string;
  merchantName: string;
  kind?: LinkKind;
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
 * WhatsApp buttons. A staff invite is also emailed (ADR-092); the other links are shared by hand (ADR-024).
 */
export function InviteLinkForm({
  action,
  children,
  submitLabel,
  merchantName,
  kind = "staff",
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
      {state.link && <LinkPanel key={state.saved} link={state.link} emailed={state.emailed} merchantName={merchantName} kind={kind} />}
      {state.next && (
        <p className="studio-invite-next">
          <a className="admin-button admin-button-quiet" href={state.next.href}>
            {state.next.label}
          </a>
        </p>
      )}
    </div>
  );
}

/** Says whether the invite email went out; without it (or when it did not) the inviter shares the link. */
export function emailedWords(emailed: InviteLinkState["emailed"], email: string): string {
  if (emailed === "sent") return `Email undangan sudah dikirim ke ${email}. Kalau belum masuk, kirim link ini lewat WhatsApp atau chat.`;
  if (emailed === "failed") return "Email undangan gagal terkirim. Kirim link ini sendiri lewat WhatsApp atau chat.";
  return "Kirim sendiri lewat WhatsApp atau chat.";
}

/** The link only exists after the action ran in the browser, so the origin is read at render. */
function LinkPanel({ link, emailed, merchantName, kind }: { link: NonNullable<InviteLinkState["link"]>; emailed?: InviteLinkState["emailed"]; merchantName: string; kind: LinkKind }) {
  const [copied, setCopied] = useState(false);
  const url = `${window.location.origin}${link.path}`;
  const message = shareMessage(kind, merchantName, url);
  return (
    <div className="studio-invite-link" role="region" aria-label={`Link untuk ${link.email}`}>
      <p>
        Link untuk <strong>{link.email}</strong>. {emailedWords(emailed, link.email)} Link hanya tampil sekali dan berlaku sampai{" "}
        {formatUntil(link.expiresAt)}.
      </p>
      <div className="studio-invite-url">
        <input readOnly value={url} aria-label={kind === "password_reset" ? "Link ganti password" : "Link undangan"} onFocus={(event) => event.currentTarget.select()} />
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
